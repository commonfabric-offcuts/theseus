import { imageKey, imageWindowHref, pictureArrowKey, pictureArrows, pictureRun, stashPictureRun } from '../../web/image-window-links.mjs';
import { stepZoom, zoomKey } from '../../web/image-view.mjs';

const hours = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function node(tag, name, text = '') {
  const el = document.createElement(tag);
  el.className = name;
  el.textContent = text;
  if (tag === 'button') el.type = 'button';
  return el;
}

function gestures(stage, image, step) {
  const pointers = new Map();
  let start, lastTap, x = 0, y = 0, zoom = 1, swiping = false, dragged = false;
  function paint(scale, dx = x, dy = y) {
    zoom = Math.max(1, Math.min(4, scale));
    // Keep small images inside the stage and large ones covering it.
    const limit = (size, space) => zoom === 1 ? 0 : Math.abs(size * zoom - space) / 2;
    const bound = (offset, max) => Math.max(-max, Math.min(max, offset));
    x = bound(dx, limit(image.width, stage.clientWidth));
    y = bound(dy, limit(image.height, stage.clientHeight));
    image.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + zoom + ')';
    stage.classList.toggle('zoomed', zoom > 1);
  }
  function begin() {
    const [a, b] = pointers.values();
    if (!a) return;
    start = { x, y, zoom, left: a.clientX, top: a.clientY, slop: a.pointerType === 'touch' ? 8 : 2 };
    if (b) {
      swiping = false;
      const rect = stage.getBoundingClientRect();
      start.cx = rect.left + rect.width / 2;
      start.cy = rect.top + rect.height / 2;
      start.left = (a.clientX + b.clientX) / 2 - start.cx - x;
      start.top = (a.clientY + b.clientY) / 2 - start.cy - y;
      start.distance = Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY));
    }
  }
  stage.onpointerdown = event => {
    if (event.button || pointers.size === 2) return;
    pointers.set(event.pointerId, event);
    dragged = pointers.size > 1;
    if (!dragged) swiping = zoom === 1;
    event.target.setPointerCapture(event.pointerId);
    begin();
  };
  stage.onpointermove = event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, event);
    dragged ||= Math.hypot(event.clientX - start.left, event.clientY - start.top) > start.slop;
    const [a, b] = pointers.values();
    if (b) {
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      const scale = Math.max(1, Math.min(4, start.zoom * distance / start.distance));
      paint(scale, (a.clientX + b.clientX) / 2 - start.cx - start.left * scale / start.zoom,
        (a.clientY + b.clientY) / 2 - start.cy - start.top * scale / start.zoom);
    } else if (zoom > 1 && dragged) paint(zoom, start.x + event.clientX - start.left, start.y + event.clientY - start.top);
  };
  function zoomAt(event) {
    const previous = lastTap;
    lastTap = null;
    if (event.pointerType === 'touch' && (!previous || event.timeStamp - previous.timeStamp > 350 ||
        Math.hypot(previous.clientX - event.clientX, previous.clientY - event.clientY) > 28)) {
      lastTap = event;
      return;
    }
    const rect = stage.getBoundingClientRect();
    // Keep the same point under the pointer when doubling the fitted image.
    if (zoom > 1) paint(1);
    else paint(2, rect.left + rect.width / 2 - event.clientX, rect.top + rect.height / 2 - event.clientY);
  }
  stage.onpointercancel = stage.onpointerup = event => {
    if (!pointers.delete(event.pointerId)) return;
    const dx = event.clientX - start.left, dy = event.clientY - start.top;
    dragged ||= Math.hypot(dx, dy) > start.slop;
    if (!dragged && event.type === 'pointerup' && event.target === image) zoomAt(event);
    else lastTap = null;
    if (swiping && event.type === 'pointerup' && Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      step(dx < 0 ? 1 : -1);
    }
    begin();
  };
  return {
    resize: () => paint(zoom),
    wasDrag: () => dragged,
    reset() { pointers.clear(); lastTap = null; paint(1); },
    key(action) {
      if (action === 'screen') paint(image.width ? parseFloat(image.dataset.width) / image.width : 1);
      else paint(action === 'fit' ? 1 : stepZoom(zoom, action === 'in' ? 1 : -1));
    },
  };
}

let styles;
export function loadStyles() {
  return styles ??= new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./picture-viewer.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); styles = undefined; reject(Error('Picture styles unavailable.')); };
    document.head.append(link);
  });
}

export function viewPicture(opener, ref, pictures, bootstrap, openWindow, keyboard) {
  const page = opener.closest('#clew');
  if (ref.signal.aborted || !opener.isConnected || !page || page.hidden || page.querySelector('.picture-viewer[open]')) return;
  let run = pictureRun({ ...ref, pictures }).pictures;
  const dialog = node('dialog', 'picture-viewer'), bar = node('header', 'picture-bar');
  const name = node('strong', 'picture-name'), by = node('span', 'picture-by'), count = node('span', 'picture-count');
  const close = node('button', 'picture-close', 'Close'), pop = node('button', 'picture-window', 'Open in its own window');
  const stage = node('div', 'picture-stage'), image = node('img', ''), status = node('span', 'picture-status');
  dialog.setAttribute('aria-label', 'Picture viewer');
  bar.setAttribute('aria-live', 'polite');
  close.autofocus = keyboard;
  status.setAttribute('role', 'status');
  image.draggable = false;
  bar.append(name, by, count, pop, close);
  stage.append(image, status);
  dialog.append(bar, stage);
  const arrows = pictureArrows(dialog, step);
  arrows.previous.textContent = '←';
  arrows.next.textContent = '→';
  const zoom = gestures(stage, image, step);
  const observer = new ResizeObserver(zoom.resize);
  const life = new AbortController();
  let index = run.findIndex(p => imageKey(p) === imageKey(ref)), serial = 0;
  function dismiss() {
    if (life.signal.aborted) return;
    life.abort();
    observer.disconnect();
    dialog.close();
    dialog.remove();
    document.documentElement.classList.remove('viewing-picture');
    if (!ref.signal.aborted && opener.isConnected) opener.focus({ preventScroll: true });
  }
  function position() {
    count.hidden = run.length < 2;
    count.textContent = count.hidden ? '' : (index + 1) + ' of ' + run.length;
    arrows.paint(index, run.length);
  }
  function step(direction) {
    if (!run[index + direction]) return;
    index += direction;
    void show();
  }
  async function show() {
    const current = run[index], ticket = ++serial;
    if (current.signal.aborted) return dismiss();
    const card = document.querySelector('#messages .message-card[data-id="' + CSS.escape(current.source_ref.id) + '"]');
    name.textContent = current.attachment.name;
    name.title = name.textContent;
    by.textContent = [card?.getAttribute('aria-label'), hours.format(current.sent)].filter(Boolean).join(', ');
    position();
    image.hidden = true;
    image.removeAttribute('src');
    status.textContent = 'Opening picture…';
    const data = await current.read().catch(() => null);
    if (ticket !== serial || life.signal.aborted) return;
    if (!data) { status.textContent = 'Picture unavailable'; return; }
    status.textContent = '';
    image.alt = current.attachment.name;
    image.dataset.width = data.width;
    image.style.maxWidth = 'min(100%, ' + data.width + 'px)';
    image.src = data.url;
    image.hidden = false;
    zoom.reset();
  }
  // The underlying thread uses a left swipe to open the overview.
  dialog.addEventListener('touchstart', event => event.stopPropagation(), { passive: true });
  close.onclick = dismiss;
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  dialog.onclick = event => {
    if (event.target === dialog || (event.target === stage && !zoom.wasDrag())) dismiss();
  };
  dialog.onkeydown = event => {
    event.stopPropagation();
    const direction = pictureArrowKey(event), action = zoomKey(event);
    if (direction || action) {
      event.preventDefault();
      if (direction) step(direction);
      else zoom.key(action);
    }
  };
  pop.onclick = () => {
    const current = run[index], child = openWindow();
    if (!child || child.closed) { status.textContent = 'Allow pop-ups to open a separate window.'; return; }
    // Only identifiers cross the window boundary. Today's image page
    // rechecks access and reads the bytes through the original message.
    stashPictureRun(child, bootstrap, { ...current, pictures: run });
    child.location.replace('/' + imageWindowHref(current));
    dismiss();
  };
  for (const signal of new Set([ref.signal, ...run.map(p => p.signal)])) {
    signal.addEventListener('abort', () => {
      const current = run[index];
      if (ref.signal.aborted || current.signal.aborted) return dismiss();
      // A live edit of a neighbor only retires its own pictures.
      run = run.filter(p => !p.signal.aborted);
      index = run.indexOf(current);
      position();
    }, { signal: life.signal });
  }
  // A People session change must conceal the viewer along with the thread.
  page.append(dialog);
  document.documentElement.classList.add('viewing-picture');
  dialog.showModal();
  if (!keyboard) dialog.focus({ preventScroll: true });
  observer.observe(stage);
  void show();
}
