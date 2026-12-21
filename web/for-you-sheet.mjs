import { unfoldMotion } from './fold-motion.mjs';

// The sheet owns its natural opening height. While it is taller, CSS still
// bounds every frame by the visible viewport, including the software keyboard.
export function resizeForYouSheet(sheet, header, handle, close, motion, signal) {
  const win = sheet.ownerDocument.defaultView;
  const height = () => sheet.getBoundingClientRect().height;
  const size = px => sheet.style.setProperty('--for-you-sheet-height', Math.max(0, px) + 'px');
  const natural = () => sheet.style.removeProperty('--for-you-sheet-height');
  let expanded = false, empty = false, drag = null, animation, suppressClick = false;

  function announce(tall) {
    expanded = tall;
    handle.setAttribute('aria-expanded', String(tall));
    handle.setAttribute('aria-label', empty ? 'Resize For you' : tall ? 'Make For you shorter' : 'Make For you taller');
    // Keep pointer input for pull-down dismissal even without a taller view.
    handle.setAttribute('aria-disabled', String(empty));
    handle.tabIndex = empty ? -1 : 0;
  }

  function stopMotion() {
    if (!animation) return;
    animation.onfinish = null;
    animation.cancel();
    animation = null;
  }

  function settle(tall) {
    const from = height();
    stopMotion();
    announce(tall);
    if (tall) size(win.innerHeight);
    else natural();
    const to = height();
    if (motion.matches || Math.abs(from - to) < 1) return;
    // Leave room for the whole descent before restoring the opening cap.
    if (!tall) size(Math.max(from, to));
    animation = sheet.animate([{ height: from + 'px' }, { height: to + 'px' }], unfoldMotion);
    animation.onfinish = () => {
      if (!tall) natural();
      animation = null;
    };
  }

  function release() {
    const press = drag;
    drag = null;
    if (press && header.hasPointerCapture(press.id)) header.releasePointerCapture(press.id);
    return press;
  }

  function cancel() {
    if (release()?.moving) settle(expanded);
  }

  function start(event) {
    if (drag || !event.isPrimary || event.button !== 0) return;
    // WebKit can deliver the release click after the dialog closes.
    // A new press always starts a fresh interaction.
    suppressClick = false;
    if (event.target.closest('button') && !handle.contains(event.target)) return;
    drag = { id: event.pointerId, y: event.clientY, samples: [event] };
  }

  // Trim on release too. A sample can expire after the final move.
  // With no recent movement the release itself gives a zero-length interval.
  function recordSample(samples, event) {
    samples.push(event);
    while (samples[0].timeStamp < event.timeStamp - 100) samples.shift();
    return samples[0];
  }

  function move(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const dy = event.clientY - drag.y;
    if (!drag.moving) {
      if (Math.abs(dy) < 6) return;
      drag.moving = suppressClick = true;
      drag.from = height();
      stopMotion();
      header.setPointerCapture(drag.id);
    }
    size(drag.from - (empty ? Math.max(0, dy) : dy));
    recordSample(drag.samples, event);
  }

  function end(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const press = release();
    if (!press.moving) return;
    const sample = recordSample(press.samples, event);
    const elapsed = event.timeStamp - sample.timeStamp;
    const distance = event.clientY - sample.clientY;
    // A short, fast throw can dismiss, but a held pull cannot coast.
    const flick = elapsed > 0 && distance >= 24 && distance / elapsed >= .7;
    const at = height();
    if (!expanded && (at < press.from * .75 || flick)) {
      // A refused close must leave the draft in an open, usable sheet.
      settle(false);
      close();
      return;
    }
    if (empty) return settle(false);
    natural();
    const opening = height();
    size(win.innerHeight);
    const tall = parseFloat(win.getComputedStyle(sheet).maxBlockSize);
    size(at);
    settle(at > (opening + tall) / 2);
  }

  announce(false);
  header.addEventListener('pointerdown', start, { signal });
  win.addEventListener('pointermove', move, { signal });
  win.addEventListener('pointerup', end, { signal });
  win.addEventListener('pointercancel', event => {
    if (event.pointerId === drag?.id) cancel();
  }, { signal });
  header.addEventListener('lostpointercapture', event => {
    if (event.target === header && event.pointerId === drag?.id) cancel();
  }, { signal });
  win.addEventListener('blur', cancel, { signal });
  win.addEventListener('resize', () => {
    if (expanded && !drag?.moving) size(win.innerHeight);
  }, { signal });
  handle.addEventListener('click', event => {
    if (!sheet.open || empty || (suppressClick && event.detail)) {
      event.preventDefault();
      event.stopPropagation();
    } else settle(!expanded);
    suppressClick = false;
  }, { signal });
  return {
    setEmpty(value) {
      if (empty === value) return;
      empty = value;
      release();
      settle(false);
    },
    reset() {
      release();
      stopMotion();
      natural();
      empty = false;
      announce(false);
    },
  };
}
