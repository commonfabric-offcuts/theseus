// A right swipe over the Reader's message is its existing Fold message act.
// The dossier's thresholds and natural trackpad direction (stack-feed.mjs).
import { listen } from './in-place-navigation.mjs';

export const GAP = 250;
export const DONE_GAP = 400;
const ACROSS = 80, VERTICAL = 40, SIDEWAYS_SLACK = 2;
const RELEASE_IDLE = 600, FLICK_TAIL = 4;
const CONTROL = 'a,button,input,textarea,select,summary,[contenteditable],[role=button]:not(.message-card),.reader-end';
function sideways(target, surface) {
  for (let at = target; at && at !== surface; at = at.parentElement) {
    if (at.scrollWidth - at.clientWidth > SIDEWAYS_SLACK && /^(auto|scroll)$/.test(surface.ownerDocument.defaultView.getComputedStyle(at).overflowX)) return true;
  }
  return false;
}

// A gesture can outlive its original card, or cross the Dock and Reader.
// Only a full quiet interval after the *last* event starts another swipe.
const bursts = new WeakMap();
const watching = new WeakSet();
export function continuingWheelSwipe(doc, event) {
  const burst = bursts.get(doc);
  return Boolean(burst?.done && event.timeStamp - burst.last < burst.gap);
}
export function consumeTail(doc, event) {
  const burst = bursts.get(doc);
  if (!burst?.done) return false;
  if (!continuingWheelSwipe(doc, event)) {
    bursts.delete(doc);
    return false;
  }
  burst.last = Math.max(burst.last, event.timeStamp);
  if (!event.defaultPrevented && event.deltaX && Math.abs(event.deltaX) >= Math.abs(event.deltaY)) event.preventDefault();
  return true;
}
function observeTail(event) {
  consumeTail(event.currentTarget, event);
}
function consume(doc, last, committed = true) {
  bursts.set(doc, { done: true, last, gap: committed ? DONE_GAP : GAP });
  if (watching.has(doc)) return;
  listen(doc, 'wheel', observeTail, { capture: true, passive: false });
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel'])
    listen(doc, type, observeTail, { capture: true, passive: true });
  watching.add(doc);
}

function endDrag(state, accepted = false) {
  if (!state) return;
  if (state.timer != null) clearTimeout(state.timer);
  const drag = state.drag;
  state.drag = null;
  drag?.end(accepted);
}
function settleWheel(doc, burst, accepted) {
  const act = burst.act;
  endDrag(burst, accepted);
  consume(doc, burst.last, accepted);
  if (accepted) act(burst.x, burst.option);
}

// The rail can hear a physical sign of release before its idle timer.
export function finishRailWheel(surface, accept = true, caughtOnly = false) {
  const doc = surface?.ownerDocument, burst = doc && bursts.get(doc);
  if (!burst?.release || burst.surface !== surface || (caughtOnly && !burst.ready)) return false;
  // A rail swipe can settle after its last wheel event. Start the momentum
  // window at the explicit signal, on the same document clock as the wheel.
  burst.last = Math.max(burst.last, doc.defaultView?.performance?.now() ?? burst.last);
  settleWheel(doc, burst, accept && burst.ready);
  return true;
}

export function wheelSwipe(surface, event, prepare, accepts = () => true, {
  release = false, strictVertical = false, allowMeta = false, commitAtThreshold = false,
} = {}) {
  const doc = surface.ownerDocument;
  if (consumeTail(doc, event)) return;
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientWidth : 1;
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? doc.defaultView.innerHeight : 1;
  const x = event.deltaX * unitX, y = event.deltaY * unitY;
  let burst = bursts.get(doc);
  const caught = burst?.release && burst.ready && burst.surface === surface;
  if (burst && event.timeStamp - burst.last >= GAP && !caught) {
    endDrag(burst);
    bursts.delete(doc);
    burst = null;
  }
  // Never prepare a second target for a pull that lost its surface, ran
  // into vertical scrolling or started in a gap between cards.
  if (burst?.refused || burst && burst.surface !== surface) {
    endDrag(burst);
    bursts.set(doc, { refused: true, last: Math.max(burst.last, event.timeStamp) });
    return;
  }
  // A shared surface can accept Command on a dossier but leave an
  // in-progress message fold or restore untouched by modified deltas.
  const ignoresMeta = !allowMeta || burst?.act?.allowMeta === false;
  if (event.ctrlKey || (event.metaKey && ignoresMeta)) {
    finishRailWheel(surface, false);
    return;
  }
  const vertical = Math.abs(y) > Math.abs(x);
  if (vertical || strictVertical && Math.abs((burst?.y ?? 0) + y) >= VERTICAL) {
    endDrag(burst);
    if (strictVertical || burst) bursts.set(doc, { refused: true, last: event.timeStamp });
    return;
  }
  if (!burst) {
    const act = release && !accepts(x) ? null : prepare(event.target, x);
    if (!act) {
      bursts.set(doc, { refused: true, last: event.timeStamp });
      return;
    }
    burst = { surface, x: 0, y: 0, act, drag: act.drag, accepts: act.accepts ?? accepts, release, trailing: 0 };
    bursts.set(doc, burst);
  }
  burst.last = event.timeStamp;
  const draws = burst.accepts;
  burst.x += x;
  if (release && !draws(burst.x)) burst.x = 0;
  burst.y += y;
  if (allowMeta) burst.drag?.modifier?.(event.metaKey, event.shiftKey);
  const across = draws(burst.x) && Math.abs(burst.x) > Math.abs(burst.y);
  const ready = across && Math.abs(burst.x) >= (burst.act.threshold ?? ACROSS);
  burst.ready = ready;
  burst.option = event.altKey;
  if (release) {
    // Reversing the same gesture is also ours while the row has moved.
    burst.owned ||= across || draws(x);
    if (burst.owned) event.preventDefault();
    // A threshold commit replaces the center in this event. Capture the
    // visible card without laying out a pull that would never be painted.
    if (ready && commitAtThreshold) { settleWheel(doc, burst, true); return; }
    burst.drag?.move(across ? -burst.x : 0, ready);
    burst.trailing = draws(x) && Math.abs(x) < 2 ? burst.trailing + 1 : 0;
    clearTimeout(burst.timer);
    if (ready && burst.trailing >= FLICK_TAIL) settleWheel(doc, burst, true);
    else burst.timer = setTimeout(() => {
      if (bursts.get(doc) !== burst) return;
      // Start holding the tail when the pull releases, even after a pause.
      if (ready) finishRailWheel(surface);
      else { bursts.delete(doc); endDrag(burst); }
    }, ready ? (burst.act.idle ?? RELEASE_IDLE) : GAP);
    return;
  }
  if (burst.drag) {
    burst.drag.move(across ? -burst.x : 0, ready);
    if (burst.timer != null) clearTimeout(burst.timer);
    burst.timer = setTimeout(() => endDrag(burst), GAP);
  }
  if (!across) return;
  event.preventDefault();
  if (!ready) return;
  settleWheel(doc, burst, true);
}

// A Dock folder can finish the same touch through pointer capture.
export function commitTouchSwipe(doc, event) {
  endDrag(bursts.get(doc));
  consume(doc, event.timeStamp);
}

// A finger previews the same threshold and invokes its action only on release.
export function touchSwipe(surface, prepare, accepts = () => true, { suppressShortClick = false, strictVertical = false } = {}) {
  const doc = surface.ownerDocument;
  let finger = null;
  const otherContact = event => { if (event.touches.length !== 1) cancel(); };
  const releaseFinger = () => {
    const began = finger;
    finger = null;
    if (began?.act?.horizontal) doc.removeEventListener('touchstart', otherContact, true);
    return began;
  };
  const cancel = () => endDrag(releaseFinger());
  const sidewaysMotion = (start, touch) => {
    if (strictVertical && touch && Math.abs(touch.clientY - start.y) >= VERTICAL) start.refused = true;
    if (!touch || Math.abs(touch.clientY - start.y) > VERTICAL || doc.getSelection()?.isCollapsed === false) return null;
    if (strictVertical && start.refused) return null;
    return touch.clientX - start.x;
  };
  surface.addEventListener('touchstart', event => {
    cancel();
    const touch = event.touches?.length === 1 ? event.touches[0] : null;
    if (!touch || doc.getSelection()?.isCollapsed === false) return;
    const blocked = consumeTail(doc, event);
    const act = blocked ? null : prepare(event.target);
    if (!blocked && !act) return;
    finger = { id: touch.identifier, x: touch.clientX, y: touch.clientY, act, drag: act?.drag, blocked };
    if (act?.horizontal) doc.addEventListener('touchstart', otherContact, { capture: true, passive: true });
  }, { passive: true });
  // A finger that landed in the tail stays blocked through lift, even
  // after a long hold. Leave taps and vertical scrolling alone.
  const blockedTouch = (start, touch, event) => {
    if (consumeTail(doc, event) && !start.blocked) {
      endDrag(start);
      start.blocked = true;
    }
    if (!start.blocked) return false;
    if (touch && Math.abs(touch.clientX - start.x) > Math.max(8, Math.abs(touch.clientY - start.y)))
      event.preventDefault();
    return true;
  };
  surface.addEventListener('touchmove', event => {
    if (!finger) return;
    const touch = [...event.touches].find(each => each.identifier === finger.id);
    if (blockedTouch(finger, touch, event)) return;
    if (strictVertical && touch && Math.abs(touch.clientY - finger.y) >= VERTICAL) finger.refused = true;
    const across = event.touches.length === 1 ? sidewaysMotion(finger, touch) : null;
    const down = touch ? Math.abs(touch.clientY - finger.y) : 0;
    if (finger.act.horizontal && across !== null && !finger.direction && Math.max(Math.abs(across), down) > 8)
      finger.direction = Math.abs(across) > down ? 'across' : 'down';
    if (across === null || finger.direction === 'down') {
      // Withdraw the visual preview now, but report the outcome on release.
      if (!finger.previewStopped) {
        finger.previewStopped = true;
        finger.drag?.stopPreview?.();
      }
      return;
    }
    if ((suppressShortClick || finger.act.horizontal) && Math.abs(across) > Math.max(8, down)) finger.slid = true;
    if (!finger.drag || finger.previewStopped) return;
    const moving = accepts(across) && (!finger.act.horizontal || across > 0) && Math.abs(across) > down;
    finger.drag.modifier?.(event.metaKey, event.shiftKey);
    finger.drag.move(moving ? across : 0, moving && Math.abs(across) >= ACROSS && (finger.act.accepts?.(across) ?? true));
  }, { passive: false });
  surface.addEventListener('touchcancel', cancel, { passive: true });
  surface.addEventListener('touchend', event => {
    if (!finger) return;
    const began = releaseFinger();
    const touch = [...(event.changedTouches ?? [])].find(each => each.identifier === began.id);
    if (blockedTouch(began, touch, event)) return;
    const across = sidewaysMotion(began, touch);
    const accepted = across !== null && accepts(across) && Math.abs(across) >= ACROSS &&
      (began.act.accepts?.(across) ?? true) && (!began.act.horizontal || (!began.previewStopped && across > 0 && event.touches?.length === 0));
    if (accepted && began.act.horizontal) {
      began.drag?.modifier?.(event.metaKey, event.shiftKey);
      began.drag?.move(across, true);
    }
    if (!accepted || !began.act.horizontal) endDrag(began, accepted);
    if ((suppressShortClick || began.act.horizontal) && (began.slid ||
        began.act.horizontal && began.previewStopped && began.direction === 'down' ||
        across !== null && Math.abs(across) > Math.max(8, Math.abs(touch.clientY - began.y)))) event.preventDefault();
    if (accepted) {
      event.preventDefault();
      commitTouchSwipe(doc, event);
      began.act(across, event.altKey);
    }
  }, { passive: false });
  return cancel;
}

export function messageFoldSwipe(surface, prepare, { strictVertical = true } = {}) {
  const start = touch => target => target?.closest?.(CONTROL) || sideways(target, surface) ||
    surface.ownerDocument.getSelection()?.isCollapsed === false ? null : prepare(target, { touch });
  touchSwipe(surface, start(true), across => across > 0, { strictVertical });
  surface.addEventListener('wheel', event => wheelSwipe(surface, event, start(false), across => across < 0, { strictVertical }), { passive: false });
}
