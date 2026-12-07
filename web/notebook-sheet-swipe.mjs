import { scrollsSideways } from './message-fold-swipe.mjs';

const SLOP = 8;
const FLICK_DISTANCE = 48;
const FLICK_MS = 90;
const FLICK_SPEED = 0.6;
const WHEEL_IDLE_MS = 160;
const FIELD = 'input,textarea,select,[contenteditable]:not([contenteditable=false])';

export function notebookSheetSwipe(dialog, surface, { signal, current, scrolls, close }) {
  const doc = dialog.ownerDocument;
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let touch, wheel, wheelTimer, offset = 0;

  const clear = () => {
    offset = 0;
    delete dialog.dataset.notebookSwipe;
    dialog.style.removeProperty('--notebook-swipe-x');
    dialog.style.removeProperty('--notebook-swipe-backdrop');
  };
  const springBack = () => {
    if (!offset) return;
    if (reduced?.matches) { clear(); return; }
    offset = 0;
    dialog.dataset.notebookSwipe = 'returning';
    dialog.style.removeProperty('--notebook-swipe-x');
    dialog.style.removeProperty('--notebook-swipe-backdrop');
  };
  dialog.addEventListener('transitionend', event => {
    if (event.target === dialog && event.propertyName === 'translate' &&
        dialog.dataset.notebookSwipe === 'returning') clear();
  }, { signal });

  const paint = (distance, width) => {
    if (reduced?.matches || distance <= 0) { clear(); return; }
    offset = distance;
    dialog.dataset.notebookSwipe = 'pulling';
    dialog.style.setProperty('--notebook-swipe-x', `${offset}px`);
    dialog.style.setProperty('--notebook-swipe-backdrop', String(Math.max(0, 1 - offset / width)));
  };
  const inside = target => target?.nodeType === 1 && surface.contains(target);
  const eligible = target => current() && inside(target) && !target.closest(FIELD) &&
    doc.getSelection()?.isCollapsed !== false && !scrollsSideways(target, dialog) &&
    !scrolls(target, -1, 0);
  const settle = (gesture, flick = false) => {
    if (gesture && current() &&
        (gesture.distance >= gesture.width / 3 || (!reduced?.matches && flick))) close();
    else springBack();
  };
  const reset = () => {
    clearTimeout(wheelTimer);
    wheel = touch = null;
    clear();
  };
  signal.addEventListener('abort', reset, { once: true });
  reduced?.addEventListener('change', clear, { signal });
  const cancelTouch = () => {
    if (touch?.owned) springBack();
    touch = null;
  };
  const onTouchStart = event => {
    cancelTouch();
    if (event.touches.length !== 1 || !eligible(event.target)) return;
    clearTimeout(wheelTimer);
    wheel = null;
    const finger = event.touches[0];
    touch = { id: finger.identifier, x: finger.clientX, y: finger.clientY, width: dialog.clientWidth,
      distance: 0, last: { x: finger.clientX, at: event.timeStamp }, speed: 0 };
  };
  const onTouchMove = event => {
    if (!touch) return;
    const finger = event.touches[0];
    if (event.touches.length !== 1 || finger.identifier !== touch.id || !event.cancelable || event.defaultPrevented ||
        !current() || doc.getSelection()?.isCollapsed === false) { cancelTouch(); return; }
    const dx = finger.clientX - touch.x, dy = Math.abs(finger.clientY - touch.y);
    if (!touch.owned) {
      if (Math.max(Math.abs(dx), dy) <= SLOP) return;
      if (dx <= dy) { cancelTouch(); return; }
      touch.owned = true;
    }
    event.preventDefault();
    const elapsed = event.timeStamp - touch.last.at;
    if (elapsed > 0 && finger.clientX !== touch.last.x) {
      touch.speed = (finger.clientX - touch.last.x) / elapsed;
      touch.last = { x: finger.clientX, at: event.timeStamp };
    }
    touch.distance = dx;
    paint(dx, touch.width);
  };
  const onTouchEnd = event => {
    const gesture = touch;
    touch = null;
    if (!gesture?.owned) return;
    event.preventDefault();
    const finger = [...event.changedTouches].find(point => point.identifier === gesture.id);
    if (!finger || event.touches.length || doc.getSelection()?.isCollapsed === false) {
      springBack();
      return;
    }
    gesture.distance = finger.clientX - gesture.x;
    if (gesture.distance <= Math.abs(finger.clientY - gesture.y)) { springBack(); return; }
    const flick = gesture.distance >= FLICK_DISTANCE && gesture.speed >= FLICK_SPEED &&
      event.timeStamp - gesture.last.at <= FLICK_MS;
    settle(gesture, flick);
  };

  const onWheel = event => {
    if (touch || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    if (!wheel) {
      if (!inside(event.target) || (!event.deltaX && !event.deltaY)) return;
      wheel = {
        owned: event.cancelable && -event.deltaX > Math.abs(event.deltaY) && eligible(event.target),
        width: dialog.clientWidth, distance: 0,
      };
    }
    const gesture = wheel;
    if (gesture.owned) {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? gesture.width : 1;
      gesture.distance = Math.max(0, gesture.distance - event.deltaX * unit);
      paint(gesture.distance, gesture.width);
    }
    // Browsers expose a trackpad pan as wheel events without a release event.
    // Settle only when the burst ends so a short pull or reversal can return.
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => {
      wheel = null;
      if (gesture.owned) settle(gesture);
    }, WHEEL_IDLE_MS);
  };
  return { onTouchStart, onTouchMove, onTouchEnd, cancelTouch, onWheel, reset };
}
