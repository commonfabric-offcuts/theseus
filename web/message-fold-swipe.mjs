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

function endWheelDrag(burst) {
  if (burst.timer != null) clearTimeout(burst.timer);
  burst.act?.drag?.end();
}
export function wheelSwipe(surface, event, prepare, accepts = () => true) {
  const doc = surface.ownerDocument;
  const unitX = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? surface.clientWidth : 1;
  const unitY = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? doc.defaultView.innerHeight : 1;
  const x = event.deltaX * unitX, y = event.deltaY * unitY;
  let burst = bursts.get(doc);
  if (burst && event.timeStamp - burst.last >= GAP) {
    endWheelDrag(burst);
    bursts.delete(doc);
    burst = null;
  }
  if (event.ctrlKey || event.metaKey) return;
  if (Math.abs(y) > Math.abs(x)) {
    if (burst?.done) burst.last = event.timeStamp;
    else if (burst) {
      endWheelDrag(burst);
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
    if (burst) endWheelDrag(burst);
    burst = { surface, x: 0, y: 0, act: prepare(event.target), done: false };
    bursts.set(doc, burst);
  }
  burst.last = event.timeStamp;
  burst.x += x;
  burst.y += y;
  if (!burst.act) return;
  const across = accepts(burst.x) && Math.abs(burst.x) > Math.abs(burst.y);
  if (burst.act.drag) {
    burst.act.drag.move(across ? -burst.x : 0);
    if (burst.timer != null) clearTimeout(burst.timer);
    burst.timer = setTimeout(() => endWheelDrag(burst), GAP);
  }
  if (!across) return;
  event.preventDefault();
  if (Math.abs(burst.x) < ACROSS) return;
  const act = burst.act;
  endWheelDrag(burst);
  burst.done = true; burst.act = null; burst.surface = null;
  if (!watching.has(doc)) {
    listen(doc, 'wheel', observeConsumedWheel, { capture: true, passive: true });
    watching.add(doc);
  }
  act(burst.x, event.altKey);
}

export function messageFoldSwipe(surface, prepare) {
  let finger = null;
  const start = target => target?.closest?.(CONTROL) || sideways(target, surface) || window.getSelection()?.isCollapsed === false ? null : prepare();
  surface.addEventListener('touchstart', event => {
    const touch = event.touches?.length === 1 ? event.touches[0] : null;
    finger?.act?.drag?.end();
    finger = touch ? { id: touch.identifier, x: touch.clientX, y: touch.clientY, act: start(event.target) } : null;
  }, { passive: true });
  surface.addEventListener('touchmove', event => {
    const drag = finger?.act?.drag;
    if (!drag) return;
    const touch = [...event.touches].find(each => each.identifier === finger.id);
    if (event.touches.length !== 1 || !touch || Math.abs(touch.clientY - finger.y) > VERTICAL ||
        window.getSelection()?.isCollapsed === false) {
      drag.end(); finger.act.drag = null; return;
    }
    const across = touch.clientX - finger.x;
    drag.move(across > Math.abs(touch.clientY - finger.y) ? across : 0);
  }, { passive: true });
  surface.addEventListener('touchcancel', () => { finger?.act?.drag?.end(); finger = null; }, { passive: true });
  surface.addEventListener('touchend', event => {
    const began = finger; finger = null;
    began?.act?.drag?.end();
    const touch = [...(event.changedTouches ?? [])].find(each => each.identifier === began?.id);
    if (!began?.act || !touch || touch.clientX - began.x < ACROSS || Math.abs(touch.clientY - began.y) > VERTICAL) return;
    if (window.getSelection()?.isCollapsed !== false) { event.preventDefault(); began.act(); }
  }, { passive: false });
  surface.addEventListener('wheel', event => wheelSwipe(surface, event, start, across => across < 0), { passive: false });
}
