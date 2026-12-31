// The full list covers the reading column without replacing the reader.
// Keeping its layout lets the reading anchor and journal keep tracking
// arrivals while the list scrolls independently.
export function overview(doc, signal, paint) {
  const win = doc.defaultView, page = doc.getElementById('clew');
  const list = doc.getElementById('all-threads'), back = doc.getElementById('back-to-thread');
  const close = doc.getElementById('close-thread'), history = win.history;
  const startButton = doc.getElementById('new-thread'), heading = doc.getElementById('thread-heading');
  const controls = [...doc.querySelectorAll('[aria-controls=all-threads]')];
  const behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== list);
  let restore, available = false;
  function show(open) {
    if (open === !list.hidden) return;
    list.hidden = !open;
    doc.documentElement.classList.toggle('show-threads', open);
    for (const node of behind) node.inert = open;
    for (const button of controls) button.setAttribute('aria-expanded', String(open));
    if (open) {
      back.after(startButton);
      paint();
      list.scrollTop = 0;
      back.focus({ preventScroll: true });
    } else {
      heading.append(startButton);
      doc.getElementById('day-list').replaceChildren();
      doc.getElementById('past-list').replaceChildren();
      restore?.focus({ preventScroll: true });
      restore = null;
    }
    list.dispatchEvent(new Event('toggle'));
  }
  function dismiss() {
    if (history.state?.clewThreads) history.back();
    else show(false);
  }
  function open(trigger) {
    if (!available || signal.aborted) return;
    if (!list.hidden) return dismiss();
    restore = trigger;
    try { history.pushState({ ...history.state, clewThreads: true }, ''); }
    catch { /* Back button and Escape still work if history is full. */ }
    show(true);
  }
  for (const button of controls) button.addEventListener('click', () => open(button), { signal });
  back.addEventListener('click', dismiss, { signal });
  list.addEventListener('dismiss', dismiss, { signal });
  list.addEventListener('restore', () => {
    if (available) show(Boolean(history.state?.clewThreads));
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (list.hidden || event.defaultPrevented || event.isComposing || event.key !== 'Escape' || page.dataset.panel || event.target.closest('dialog[open]')) return;
    event.preventDefault();
    dismiss();
  }, { signal });
  const narrow = win.matchMedia('(max-width: 1199px)');
  let start;
  page.addEventListener('touchstart', event => {
    const point = event.touches[0];
    start = narrow.matches && !list.inert && list.hidden && !page.dataset.panel && event.touches.length === 1 &&
      !event.target.closest('a,button,textarea,input,pre,.md-table-wrap,[contenteditable]') &&
      point.clientX < win.innerWidth - 24 && doc.getSelection()?.isCollapsed ? point : null;
  }, { signal, passive: true });
  page.addEventListener('touchcancel', () => { start = null; }, { signal, passive: true });
  page.addEventListener('touchend', event => {
    const origin = start;
    start = null;
    if (!origin || event.touches.length || event.defaultPrevented || !list.hidden ||
        !narrow.matches || page.dataset.panel || !doc.getSelection()?.isCollapsed) return;
    const point = event.changedTouches[0];
    if (origin.clientX - point.clientX > 70 && Math.abs(point.clientY - origin.clientY) < 36)
      open(controls[0]);
  }, { signal, passive: true });
  signal.addEventListener('abort', () => {
    restore = null;
    show(false);
    close.hidden = true;
    for (const id of ['day-list','past-list','thread-total','overview-title','overview-path'])
      doc.getElementById(id).replaceChildren();
  }, { once: true });
  return active => {
    close.hidden = !active;
    if (!available) {
      available = true;
      // On reload, only the top page can own focus and cover the feed.
      if (history.state?.clewThreads && !history.state?.clewSettings) show(true);
    }
  };
}
