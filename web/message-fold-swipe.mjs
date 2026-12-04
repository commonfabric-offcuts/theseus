// A right swipe over the Reader's message is its existing Fold message act.
// The dossier's thresholds and natural trackpad direction (stack-feed.mjs).
import { listen } from './in-place-navigation.mjs';

const ACROSS = 80, VERTICAL = 40, GAP = 250, SIDEWAYS_SLACK = 2;
const CONTROL = 'a,button,input,textarea,select,[role=button],.reader-end';
function sideways(target, surface) {
  for (let at = target; at && at !== surface; at = at.parentElement) {
    if (at.scrollWidth - at.clientWidth > SIDEWAYS_SLACK && /^(auto|scroll)$/.test(surface.ownerDocument.defaultView.getComputedStyle(at).overflowX)) return true;
  }
  return false;
}

// A consumed wheel stream can cross the rail or outlast the Reader. Observe
// it on the document while leaving scrolling on other surfaces to the browser.
const bursts = new WeakMap();
const watching = new WeakSet();
function observeConsumedWheel(event) {
  const doc = event.currentTarget, burst = bursts.get(doc);
  if (!burst?.done) return;
  if (event.timeStamp - burst.last >= GAP) bursts.delete(doc);
  else if (!event.ctrlKey && !event.metaKey) burst.last = event.timeStamp;
}

function endDrag(state, accepted = false) {
  if (!state) return;
  if (state.timer != null) clearTimeout(state.timer);
  const drag = state.drag;
  state.drag = null;
  drag?.end(accepted);
}
export function wheelSwipe(surface, event, prepare, accepts = () => true) {
  const doc = surface.ownerDocument;
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientWidth : 1;
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? doc.defaultView.innerHeight : 1;
  const x = event.deltaX * unitX, y = event.deltaY * unitY;
  let burst = bursts.get(doc);
  if (burst && event.timeStamp - burst.last >= GAP) {
    endDrag(burst);
    bursts.delete(doc);
    burst = null;
  }
  if (event.ctrlKey || event.metaKey) return;
  if (Math.abs(y) > Math.abs(x)) {
    if (burst?.done) burst.last = event.timeStamp;
    else if (burst) {
      endDrag(burst);
      bursts.delete(doc);
    }
    return;
  }
  if (burst?.done) {
    burst.last = event.timeStamp;
    event.preventDefault();
    return;
  }
  if (!burst || burst.surface !== surface) {
    if (burst) endDrag(burst);
    const act = prepare(event.target);
    burst = { surface, x: 0, y: 0, act, drag: act?.drag, done: false };
    bursts.set(doc, burst);
  }
  burst.last = event.timeStamp;
  burst.x += x;
  burst.y += y;
  if (!burst.act) return;
  const across = accepts(burst.x) && Math.abs(burst.x) > Math.abs(burst.y);
  const ready = across && Math.abs(burst.x) >= ACROSS;
  if (burst.drag) {
    burst.drag.move(across ? -burst.x : 0, ready);
    if (burst.timer != null) clearTimeout(burst.timer);
    burst.timer = setTimeout(() => endDrag(burst), GAP);
  }
  if (!across) return;
  event.preventDefault();
  if (!ready) return;
  const act = burst.act;
  endDrag(burst, true);
  burst.done = true; burst.act = null; burst.surface = null;
  if (!watching.has(doc)) {
    listen(doc, 'wheel', observeConsumedWheel, { capture: true, passive: true });
    watching.add(doc);
  }
  act(burst.x, event.altKey);
}

// A finger previews the same threshold and invokes its action only on release.
export function touchSwipe(surface, prepare, accepts = () => true) {
  const doc = surface.ownerDocument;
  let finger = null;
  const cancel = () => { endDrag(finger); finger = null; };
  const sidewaysMotion = (start, touch) => {
    if (!touch || Math.abs(touch.clientY - start.y) > VERTICAL || doc.getSelection()?.isCollapsed === false) return null;
    return touch.clientX - start.x;
  };
  surface.addEventListener('touchstart', event => {
    cancel();
    const touch = event.touches?.length === 1 ? event.touches[0] : null;
    if (!touch || doc.getSelection()?.isCollapsed === false) return;
    const act = prepare(event.target);
    if (act) finger = { id: touch.identifier, x: touch.clientX, y: touch.clientY, act, drag: act.drag };
  }, { passive: true });
  surface.addEventListener('touchmove', event => {
    if (!finger?.drag || finger.previewStopped) return;
    const touch = [...event.touches].find(each => each.identifier === finger.id);
    const across = event.touches.length === 1 ? sidewaysMotion(finger, touch) : null;
    if (across === null) {
      // Withdraw the visual preview now, but report the outcome on release.
      finger.previewStopped = true;
      finger.drag.stopPreview?.();
      return;
    }
    const moving = accepts(across) && Math.abs(across) > Math.abs(touch.clientY - finger.y);
    finger.drag.move(moving ? across : 0, moving && Math.abs(across) >= ACROSS);
  }, { passive: true });
  surface.addEventListener('touchcancel', cancel, { passive: true });
  surface.addEventListener('touchend', event => {
    if (!finger) return;
    const began = finger; finger = null;
    const touch = [...(event.changedTouches ?? [])].find(each => each.identifier === began.id);
    const across = sidewaysMotion(began, touch);
    const accepted = across !== null && accepts(across) && Math.abs(across) >= ACROSS;
    endDrag(began, accepted);
    if (accepted) {
      event.preventDefault();
      began.act(across, event.altKey);
    }
  }, { passive: false });
  return cancel;
}

export function messageFoldSwipe(surface, prepare) {
  const start = target => target?.closest?.(CONTROL) || sideways(target, surface) ||
    surface.ownerDocument.getSelection()?.isCollapsed === false ? null : prepare();
  touchSwipe(surface, start, across => across > 0);
  surface.addEventListener('wheel', event => wheelSwipe(surface, event, start, across => across < 0), { passive: false });
}
