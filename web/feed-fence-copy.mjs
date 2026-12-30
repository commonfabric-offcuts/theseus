import { onLayout } from './after-paint.mjs';

// A feed card is a native button. Its Copy buttons live outside it and point
// back to the fence that owns their text, geometry and place in the tab order.
const controls = new WeakMap();
const fences = new WeakMap();
let nextAnchor = 0;

export const feedFence = control => fences.get(control);
export const feedControl = anchor => controls.get(anchor);

function previewBounds(preview, win) {
  return preview && ['hidden', 'clip'].includes(win.getComputedStyle(preview).overflowY)
    ? preview.getBoundingClientRect() : null;
}

export function pairFeedFence(anchor, control) {
  anchor.id = 'feed-fence-' + ++nextAnchor;
  control.setAttribute('aria-controls', anchor.id);
  anchor.classList.add('feed-fence-anchor');
  control.classList.add('feed-fence-copy');
  control.tabIndex = -1; // MessageMenu inserts it at the code's source position.
  controls.set(anchor, control);
  fences.set(control, anchor);
}

export function feedCopyBounds(anchor, control, chatPreview) {
  const inline = anchor.classList.contains('md-code');
  const rect = inline ? [...anchor.getClientRects()].at(-1) : anchor.getBoundingClientRect();
  if (!rect?.width || !rect.height) return null;
  const win = anchor.ownerDocument.defaultView;
  const style = win.getComputedStyle(control);
  const width = parseFloat(style.width), height = parseFloat(style.height);
  const rtl = style.direction === 'rtl';
  let left = rtl ? rect.left : rect.right - width;
  let top = inline ? rect.top + (rect.height - height) / 2 : rect.top;
  if (control.dataset.linkedCode !== undefined) {
    // Leave the whole chip available to open its link, including short labels.
    const beside = rtl ? rect.left - width : rect.right;
    const edge = chatPreview ?? anchor.closest('.message-card, .reading-pane article, .deck-card, .wiki-notes-editor, .formatted')?.getBoundingClientRect();
    if (!edge) left = beside;
    else {
      const clip = chatPreview ?? previewBounds(anchor.closest('.message-preview'), win) ?? edge;
      const first = Math.max(edge.top, clip.top), last = Math.min(edge.bottom, clip.bottom);
      // Do not clamp a hidden link's button up onto the last visible line.
      if (chatPreview && (rect.top >= last || rect.bottom <= first)) return null;
      if (beside >= edge.left && beside + width <= edge.right) {
        left = beside;
        if (last - first >= height) top = Math.max(first, Math.min(top, last - height));
      } else if (rect.top - height >= first) top = rect.top - height;
      else if (rect.bottom + height <= last) top = rect.bottom;
    }
  }
  return { left, top, right: left + width, bottom: top + height };
}

export function positionFeedCopy(control, bounds) {
  control.style.top = bounds.top + 'px';
  control.style.left = bounds.left + 'px';
}

export function mountFeedFences(host) {
  const doc = host?.ownerDocument, win = doc?.defaultView;
  if (!win?.requestAnimationFrame || !win.MutationObserver || !win.ResizeObserver) return;
  const layer = doc.createElement('div');
  layer.className = 'feed-fence-controls';
  host.after(layer);
  const active = new Map(), observed = new Set();
  // The feed moves the entire bubble. Store its cut relative to the card
  // so even linked inline code can reuse it on every scroll frame.
  const cuts = new WeakMap();
  function clipFor(card, preview, edge) {
    if (!card.dataset.chatCap) return previewBounds(preview, win);
    let cut = cuts.get(card);
    if (cut?.preview !== preview) {
      const rect = preview.getBoundingClientRect();
      cut = { preview, top: rect.top - edge.top, bottom: rect.bottom - edge.top,
        left: rect.left - edge.left, right: rect.right - edge.left };
      cuts.set(card, cut);
    }
    return { top: edge.top + cut.top, bottom: edge.top + cut.bottom,
      left: edge.left + cut.left, right: edge.left + cut.right };
  }
  let cancel = null;
  function position() {
    cancel = null;
    const placements = [], cards = new Map(), previews = new Map();
    for (const [anchor, control] of active) {
      const card = anchor.closest('.message-card');
      if (!card) continue;
      if (anchor.closest('[hidden], [inert]')) { placements.push([control, null]); continue; }
      if (!cards.has(card)) cards.set(card, card.getBoundingClientRect());
      const clip = cards.get(card);
      const preview = anchor.closest('.message-preview');
      if (preview && !previews.has(preview)) {
        previews.set(preview, clipFor(card, preview, clip));
      }
      const previewClip = previews.get(preview) ?? clip;
      const bounds = feedCopyBounds(anchor, control, card.dataset.chatCap && previews.get(preview));
      if (!bounds) { placements.push([control, null]); continue; }
      // The control can scroll out while some of its code is still visible.
      const hidden = bounds.top < Math.max(clip.top, previewClip.top) - 1 ||
        bounds.bottom > Math.min(clip.bottom, previewClip.bottom) + 1 ||
        bounds.left < clip.left - 1 || bounds.right > clip.right + 1;
      placements.push([control, hidden ? null : bounds]);
    }
    return () => {
      for (const [control, bounds] of placements) {
        if (control.hidden !== !bounds) control.hidden = !bounds;
        if (bounds) positionFeedCopy(control, bounds);
      }
    };
  }
  const schedule = () => { if (active.size) cancel ??= onLayout(win, position); };
  const resize = new win.ResizeObserver(changes => {
    for (const { target } of changes) cuts.delete(target.closest?.('.message-card'));
    schedule();
  });
  function reconcile() {
    const seen = new Set(), boxes = new Set();
    for (const anchor of host.querySelectorAll('.feed-fence-anchor')) {
      const control = controls.get(anchor);
      if (!control) continue;
      const card = anchor.closest('.message-card');
      if (!card) continue;
      boxes.add(card);
      const preview = anchor.closest('.message-preview');
      if (preview && card.dataset.chatCap) boxes.add(preview);
      seen.add(anchor);
      if (!active.has(anchor)) {
        control.dataset.message = card.dataset.id;
        layer.append(control); active.set(anchor, control); resize.observe(anchor);
      }
    }
    for (const [anchor, control] of active) if (!seen.has(anchor)) {
      resize.unobserve(anchor); control.remove(); active.delete(anchor);
    }
    for (const box of observed) if (!boxes.has(box)) { resize.unobserve(box); observed.delete(box); cuts.delete(box); }
    for (const box of boxes) if (!observed.has(box)) { resize.observe(box); observed.add(box); }
    schedule();
  }
  function hover(event, on) {
    const anchor = event.target.closest?.('.feed-fence-anchor') ?? fences.get(event.target.closest?.('.feed-fence-copy'));
    if (!anchor) return;
    const control = controls.get(anchor);
    if (on && event.pointerType === 'touch' && control.dataset.linkedCode !== undefined) return;
    if (!on && (anchor.contains(event.relatedTarget) || control.contains(event.relatedTarget))) return;
    control.toggleAttribute('data-hover', on);
  }
  function copyFocus(event, focused) {
    const anchor = fences.get(event.target);
    if (anchor?.classList.contains('inline-code-click')) {
      anchor.toggleAttribute('data-copy-focus', focused && event.target.matches(':focus-visible'));
    }
  }
  layer.addEventListener('focusin', event => copyFocus(event, true));
  layer.addEventListener('focusout', event => copyFocus(event, false));
  const geometry = ['data-chat-cap', 'data-chat-run', 'data-reply-parent-visible'];
  const mutation = new win.MutationObserver((changes = []) => {
    let rescan = !changes.length;
    for (const { target, attributeName } of changes) {
      if (geometry.includes(attributeName)) cuts.delete(target);
      else rescan = true;
    }
    if (rescan) reconcile();
    else schedule();
  });
  mutation.observe(host, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['hidden','inert','class','data-folded','data-head-open', ...geometry] });
  resize.observe(host);
  doc.addEventListener('scroll', schedule, true); win.addEventListener('resize', schedule);
  for (const el of [host, layer]) {
    el.addEventListener('pointerover', e => hover(e, true));
    el.addEventListener('pointerout', e => hover(e, false));
  }
  reconcile();
  win.addEventListener('pageshow', schedule);
  win.addEventListener('pagehide', event => {
    if (event.persisted) return;
    mutation.disconnect(); resize.disconnect(); cancel?.();
    doc.removeEventListener('scroll', schedule, true); win.removeEventListener('resize', schedule); win.removeEventListener('pageshow', schedule); layer.remove();
  });
}
