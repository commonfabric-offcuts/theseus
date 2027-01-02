import { pieceFailed } from './recovery.mjs';
// Share one request, including a close and reopen before the first response.
let loading;
export function loadOverview() {
  return loading ??= import('./thread-overview.mjs').catch(error => {
    loading = undefined;
    throw error;
  });
}

// The full list covers the reading column without replacing the reader.
// Keeping its layout lets the reading anchor and journal keep tracking
// arrivals while the list scrolls independently.
export function overview(doc, signal, paint) {
  const win = doc.defaultView, page = doc.getElementById('clew');
  const list = doc.getElementById('all-threads'), back = doc.getElementById('back-to-thread');
  const close = doc.getElementById('close-thread'), heldClose = doc.getElementById('held-close-thread'), history = win.history;
  const startButton = doc.getElementById('new-thread'), heading = doc.getElementById('thread-heading');
  const controls = [...doc.querySelectorAll('[aria-controls=all-threads]')];
  const views = doc.getElementById('topic-views'), space = doc.createElement('div');
  let behind;
  const total = doc.getElementById('thread-total');
  let restore, available = false, render, pending;
  function draw() {
    if (render) return paint();
    const request = pending = {};
    const opening = loadOverview();
    list.setAttribute('aria-busy', 'true');
    total.textContent = 'Loading threads…';
    opening.then(module => {
      if (pending !== request || signal.aborted || list.hidden) return;
      render = module.renderOverview;
      pending = null;
      paint();
      list.removeAttribute('aria-busy');
      list.dispatchEvent(new Event('threads-ready'));
    }, () => {
      if (pending !== request || signal.aborted || list.hidden) return;
      pending = null;
      list.removeAttribute('aria-busy');
      total.textContent = 'Couldn’t load threads. Try again.';
      pieceFailed('Threads', signal);
    });
  }
  function show(open) {
    if (open === !list.hidden) return;
    list.hidden = !open;
    doc.documentElement.classList.toggle('show-threads', open);
    for (const button of controls) button.setAttribute('aria-expanded', String(open));
    if (open) {
      // Keep the original tabs and reserve their place in the feed.
      space.style.height = views.getBoundingClientRect().height + 'px';
      space.style.marginBottom = win.getComputedStyle(views).marginBottom;
      views.replaceWith(space);
      views.querySelector('.open-feed').disabled = false;
      doc.getElementById('overview-title').after(views);
      behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== list &&
        node.id !== 'for-you' && !node.inert);
      for (const node of behind) node.inert = true;
      total.after(startButton);
      draw();
      list.scrollTop = 0;
      back.focus({ preventScroll: true });
    } else {
      pending = null;
      list.removeAttribute('aria-busy');
      for (const node of behind) node.inert = false;
      views.querySelector('.open-feed').disabled = true;
      space.replaceWith(views);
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
    if (!available || signal.aborted || doc.documentElement.matches('.show-team, .show-knowledge, .show-pins')) return;
    if (!list.hidden) return dismiss();
    restore = trigger;
    try { history.pushState({ ...history.state, clewThreads: true }, ''); }
    catch { /* Back button and Escape still work if history is full. */ }
    show(true);
  }
  for (const button of controls) button.addEventListener('click', () => open(button), { signal });
  // Let the next page claim history after the list has given it back.
  page.addEventListener('click', event => {
    const button = event.target.closest('.topic-tabs button:enabled, #pins-rail .pin-row, #pins-rail [data-pins=large]');
    if (!button || list.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.classList.contains('open-feed')) return dismiss();
    list.addEventListener('toggle', () => { if (!signal.aborted) button.click(); }, { once: true, signal });
    dismiss();
  }, { capture: true, signal });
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
    start = narrow.matches && !list.inert && list.hidden && !event.target.closest('#team-list, #knowledge, #pins-gallery') && !page.dataset.panel && event.touches.length === 1 &&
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
    close.hidden = heldClose.hidden = true;
    for (const id of ['day-list','past-list','thread-total','overview-title','overview-path'])
      doc.getElementById(id).replaceChildren();
  }, { once: true });
  function sync(active) {
    close.hidden = heldClose.hidden = !active;
    if (!available) {
      available = true;
      if (history.state?.clewThreads && !history.state?.clewSettings) show(true);
    }
  }
  return { sync, draw: (model, ui) => {
    if (!list.hidden && render) render(doc, model, ui);
  } };
}
