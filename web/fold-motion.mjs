// Folding in motion (1019, designer's prototype for Tony): a message folding to its
// one-line row closes up like a sheet tucked away, and the messages under it
// slide up into the room it leaves; unfolding, the message opens down out of
// its row and the messages under it make room. Nothing about what folds
// changes: the page is drawn as before, and this moves it from where it was.
// Where the page lays a node out, or null for one it does not draw (or a page that does not lay out: no motion there).
const box = node => node?.isConnected && typeof node.getClientRects === 'function' && node.getClientRects().length ? node.getBoundingClientRect() : null;
const FOLD = 260, UNFOLD = 300, EASE = 'cubic-bezier(.3,.7,.2,1)';
export const unfoldMotion = { duration: UNFOLD, easing: EASE };
// The Knowledge bench and the topic roster both keep their tiles in view
// while the groups they belong to reflow.
export function glideShelf(grid, from, to, previous, tiles) {
  const moves = [];
  for (const line of tiles) {
    const old = previous.get(line);
    if (!old) continue;
    const rect = line.getBoundingClientRect();
    const dx = old.left - rect.left, dy = old.top - rect.top;
    if (dx || dy) moves.push(line.animate([{ transform: `translate(${dx}px,${dy}px)` },
      { transform: 'none' }], unfoldMotion));
  }
  if (from.height !== to.height) moves.push(grid.animate([{ height: `${from.height}px` },
    { height: `${to.height}px` }], unfoldMotion));
  return moves;
}

const foldTranslations = new WeakSet();
const chatFolds = new WeakMap();

// Leaving Chat removes the styles on which these copies depend. Reveal each
// real row immediately, even if more than one bubble was closing.
export function finishChatFolds(replies) {
  for (const child of replies.children) chatFolds.get(child)?.();
}

// A second fold takes over the visible position of its entry. Under the
// scroll hold, retire earlier fold translations on the entry and its dossier.
export function stopFoldTranslation(entry) {
  for (let node = entry; node; node = node.parentElement) {
    for (const animation of node.getAnimations?.() ?? []) {
      if (foldTranslations.has(animation)) animation.cancel();
    }
  }
}

// The opening card is already being read. Apply the unfolding motion only
// to the surrounding pieces as they appear, leaving the card at its anchor.
export function revealDossierFrame(parts) {
  const view = parts.find(part => part?.isConnected)?.ownerDocument.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  for (const part of parts) {
    if (!part?.isConnected || part.hidden) continue;
    part.animate?.([{ clipPath: 'inset(0 0 100% 0 round 10px)', opacity: .25 },
      { clipPath: 'inset(0 0 0 0 round 10px)', opacity: 1 }], { duration: UNFOLD, easing: EASE });
  }
}

// What stands under an entry, on the screen: the entries after it in its dossier, then the dossiers after its
// dossier, as far as the window's foot.
const under = (entry, view) => {
  const out = [], foot = view.innerHeight + 40;
  for (let node = entry; node && node !== node.ownerDocument.body; node = node.parentElement) {
    if (node.matches?.('#messages, .stack-feed, .message-window-body')) break;
    for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
      if (chatFolds.has(next)) continue;
      const at = box(next); if (!at) continue;
      if (at.top > foot) break;
      out.push([next, at.top]);
    }
    if (node.matches?.('.reply-stack')) break;
  }
  // The dossiers after this one in the feed.
  const section = entry.closest?.('.reply-stack');
  for (let next = section?.nextElementSibling; next; next = next.nextElementSibling) {
    const at = box(next); if (!at) continue;
    if (at.top > foot) break;
    out.push([next, at.top]);
  }
  return out;
};

// change() redraws the page; entryOf() finds the message's entry before and after.
export function foldInMotion(doc, entryOf, change, folding, { afterHold = false } = {}) {
  const view = doc.defaultView, entry = entryOf(), from = box(entry);
  if (!view || !from || typeof entry.animate !== 'function' || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return change();
  // A tall Wheelhouse can push the whole feed below the viewport. It must
  // still slide back into view on close, along with any visible pins.
  const below = entry.parentElement?.id === 'feed-wheelhouse'
    ? ['topic-pins', 'messages'].flatMap(id => {
      const node = doc.getElementById(id), rect = box(node);
      return rect ? [[node, rect.top]] : [];
    }) : under(entry, view);
  // Folding, a still copy of the message as it was closes up over its new row.
  const ghost = folding ? entry.cloneNode(true) : null;
  const result = change();
  const animate = () => animateFold(doc, entryOf(), from, below, ghost, folding);
  // A menu choice can be inside an existing card act. Measure after that
  // hold restores the scroll position, before the browser paints.
  if (afterHold) queueMicrotask(animate);
  else animate();
  return result;
}

function animateFold(doc, after, from, below, ghost, folding) {
  const to = box(after);
  if (!to || typeof after.animate !== 'function') return;
  for (const [node, top] of below) {
    const now = box(node); if (!now) continue;
    const dy = top - now.top;
    if (Math.abs(dy) > 0.5) {
      foldTranslations.add(node.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
        { duration: folding ? FOLD : UNFOLD, easing: EASE }));
    }
  }
  const floatingHeader = after.querySelector?.('.message-window-header');
  if (folding) {
    for (const part of [ghost, ...ghost.querySelectorAll('[id], [data-id], [data-floating-entry], [data-dossier-ask]')]) {
      for (const attr of ['id', 'data-id', 'data-seq', 'data-floating-entry', 'data-floating-root', 'data-cover-window-entry', 'data-dossier-ask']) part.removeAttribute(attr);
    }
    ghost.querySelector?.('.message-window-header')?.remove();
    // Chat paints the bubble through its reply list. Append out of flow at the
    // end so the copy never splits two adjacent replies or their echoes.
    const winBody = after.closest?.('.message-window-body');
    const bubble = ghost.hasAttribute?.('data-chat-bubble') || ghost.querySelector?.(':scope > [data-chat-bubble]');
    const replies = !winBody && bubble ? after.closest?.('.reply-stack[data-view=chat] .stack-replies') : null;
    const host = replies ?? winBody, bounds = host && box(host);
    const left = bounds ? from.left - bounds.left + (host.scrollLeft || 0) - (replies?.clientLeft || 0) : from.left;
    const top = bounds ? from.top - bounds.top + (host.scrollTop || 0) - (replies?.clientTop || 0) : from.top;
    Object.assign(ghost.style, { position: bounds ? 'absolute' : 'fixed', left: `${left}px`, top: `${top}px`, width: `${from.width}px`, height: `${from.height}px`,
      margin: '0', zIndex: bounds ? '1' : '30', pointerEvents: 'none', overflow: 'hidden', boxSizing: 'border-box' });
    ghost.classList.add('fold-ghost'); ghost.setAttribute('aria-hidden', 'true'); ghost.inert = true;
    (bounds ? host : doc.body).append(ghost);
    const shut = Math.max(0, from.height - to.height);
    const closing = ghost.animate([{ clipPath: 'inset(0 0 0 0 round 10px)', opacity: 1 }, { clipPath: `inset(0 0 ${shut}px 0 round 10px)`, opacity: 0 }],
      { duration: FOLD, easing: EASE, fill: 'forwards' });
    closing.finished.catch(() => {}).finally(() => ghost.remove());
    const row = floatingHeader ? (after.querySelector?.('.message-folded') ?? after) : after;
    const fade = row.animate([{ opacity: 0 }, { opacity: 0, offset: .35 }, { opacity: 1 }], { duration: FOLD, easing: 'ease-out' });
    if (replies) chatFolds.set(ghost, () => { closing.cancel(); fade.cancel(); });
  } else {
    const open = Math.max(0, to.height - from.height);
    const card = after.querySelector?.('.message-card') ?? after;
    if (floatingHeader) {
      const parts = [...(card.children ?? [])].filter(el => !el.hidden && !el.classList?.contains('message-window-header') && !el.classList?.contains('message-folded'));
      for (const part of parts) {
        part.animate?.([{ opacity: .25 }, { opacity: 1 }], { duration: UNFOLD, easing: 'ease-out' });
      }
      const main = card.querySelector?.(':scope > .designed-card:not([hidden]), :scope > .message-preview');
      main?.animate?.([{ clipPath: `inset(0 0 ${open}px 0 round 10px)` }, { clipPath: 'inset(0 0 0 0 round 10px)' }], { duration: UNFOLD, easing: EASE });
    } else {
      if (after.parentElement?.id === 'feed-wheelhouse') {
        after.animate([{ clipPath: 'inset(0 0 100% 0)', opacity: .25 }, { clipPath: 'inset(0)', opacity: 1 }], unfoldMotion);
        return;
      }
      after.animate([{ clipPath: `inset(0 0 ${open}px 0 round 10px)` }, { clipPath: 'inset(0 0 0 0 round 10px)' }], { duration: UNFOLD, easing: EASE });
      // The words come in as it opens.
      card.animate([{ opacity: .25 }, { opacity: 1 }], { duration: UNFOLD, easing: 'ease-out' });
    }
  }
}

// The feed closing up where a dossier left it, or opening where one comes back (1054, Tony: "no sense of a void").
// Archived, its place stays empty for a beat after it lifts away, then the dossiers under it slide up together into
// it; brought back, they slide down at once to make its room. change() redraws the feed.
export const CLOSE_HOLD = 140, CLOSE_SLIDE = 260, CLOSE_EASE = 'cubic-bezier(.3,.7,.2,1)';
export function closeUp(list, change, { holdFor = CLOSE_HOLD } = {}) {
  const view = list?.ownerDocument?.defaultView;
  if (!view || typeof list?.animate !== 'function' || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return change();
  const foot = view.innerHeight + 40;
  const was = [...list.children].map(node => [node, box(node)?.top]).filter(([, top]) => top !== undefined && top < foot);
  const result = change();
  for (const [node, top] of was) {
    const now = box(node); if (!now) continue;
    const dy = top - now.top;
    if (Math.abs(dy) <= 0.5) continue;
    // Up into a void: held, then slid. Down to make room: slid at once.
    const delay = dy > 0 ? holdFor : 0;
    const hold = delay / (delay + CLOSE_SLIDE);
    node.animate([{ transform: `translateY(${dy}px)` }, ...(delay ? [{ transform: `translateY(${dy}px)`, offset: hold }] : []), { transform: 'translateY(0)' }],
      { duration: delay + CLOSE_SLIDE, easing: CLOSE_EASE });
  }
  return result;
}


// Slide the in-flow part of the folder as a unit. Transforming the first
// card would also move the tab it positions against the folder. The flex
// column keeps this temporary margin inside the folder, below its header.
export function closeCoverGap(entry, distance) {
  const view = entry.ownerDocument.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const row = entry.closest('.reply-stack')?.querySelector(':scope > .stack-record-toggle, :scope > [data-id]');
  const first = box(row) ? row : entry;
  if (typeof first.animate !== 'function') return;
  const margin = parseFloat(view.getComputedStyle(first).marginTop) || 0;
  foldTranslations.add(first.animate([{ marginTop: (margin + distance) + 'px' }, { marginTop: margin + 'px' }],
    { duration: CLOSE_SLIDE, easing: CLOSE_EASE }));
}

export function fadeQuietReturn(node, view = node.ownerDocument?.defaultView, rect = box(node)) {
  if (!view || !rect || rect.bottom <= 0 || rect.top >= view.innerHeight ||
      typeof node.animate !== 'function' || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CLOSE_SLIDE, easing: CLOSE_EASE });
  return true;
}

// Hide quiet uses the feed's normal anchored arrangement. A copy fades where
// the departing dossier was, while the survivors wait at their previous tops.
export function quietDossierMotion(list, change, { leaving = [], returning = [], didReturn }) {
  const doc = list.ownerDocument, view = doc.defaultView;
  if (!view || typeof list.animate !== 'function' || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return change();

  const visibleBox = node => {
    const rect = box(node);
    return rect && rect.bottom > 0 && rect.top < view.innerHeight ? rect : null;
  };
  const before = new Map(), beforeRoots = new Set(), ghosts = new Map();
  const leavingIds = new Set(leaving), returningIds = new Set(returning);
  for (const node of list.children) {
    const id = node.dataset.stack, rect = id && visibleBox(node);
    if (!rect) continue;
    // A loaded reply can head the section while the root is outside the page.
    const root = node.dataset.dossier ?? id;
    before.set(id, rect);
    beforeRoots.add(root);
    if (leavingIds.has(root)) ghosts.set(root, { ghost: node.cloneNode(true), rect });
  }
  const result = change();
  const after = new Map(), shownRoots = new Set();
  for (const node of list.children) {
    const id = node.dataset.stack, rect = id && box(node);
    if (!rect) continue;
    const root = node.dataset.dossier ?? id;
    after.set(id, { node, rect, root });
    shownRoots.add(root);
  }
  let delay = 0;
  for (const [root, { ghost, rect }] of ghosts) {
    if (shownRoots.has(root)) continue;
    for (const part of [ghost, ...ghost.querySelectorAll('[id]')]) part.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    Object.assign(ghost.style, { position: 'fixed', top: rect.top + 'px', left: rect.left + 'px',
      width: rect.width + 'px', height: rect.height + 'px', margin: '0', boxSizing: 'border-box', pointerEvents: 'none', zIndex: '30' });
    doc.body.append(ghost);
    ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CLOSE_HOLD, easing: CLOSE_EASE, fill: 'forwards' })
      .finished.catch(() => {}).finally(() => ghost.remove());
    delay = CLOSE_HOLD;
  }

  for (const [id, { node, rect, root }] of after) {
    const previous = before.get(id);
    if (returningIds.has(root) && !beforeRoots.has(root) && fadeQuietReturn(node, view, rect)) {
      didReturn?.(node, root);
    } else if (previous) {
      const shift = previous.top - rect.top;
      if (Math.abs(shift) > .5) node.animate([{ transform: `translateY(${shift}px)` }, { transform: 'translateY(0)' }],
        { delay, duration: CLOSE_SLIDE, easing: CLOSE_EASE, fill: 'backwards' });
    }
  }
  return result;
}

// Snapshot before the live paint moves any cards into the Record.
export function captureRecordFolds(list, cards, candidates, roots, {
  scroller = null, rootOf = node => node.closest('.reply-stack')?.dataset.stack, motion = true, preferred = null,
  replyOpening = null, readingAfterScroll = null,
} = {}) {
  const doc = list.ownerDocument, view = doc.defaultView;
  if (!view?.requestAnimationFrame || !roots.size) return null;
  const viewport = scroller?.getBoundingClientRect();
  const top = Math.max(0, viewport?.top ?? 0), bottom = Math.min(view.innerHeight, viewport?.bottom ?? view.innerHeight);
  const inView = rect => rect && rect.bottom > top && rect.top < bottom;
  const inDossier = node => roots.has(rootOf(node));
  const reduced = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const latest = new Map();
  for (const node of cards) if (inDossier(node)) {
    const root = rootOf(node);
    const previous = latest.get(root);
    if (!previous || Number(node.dataset.seq) > Number(previous.dataset.seq)) latest.set(root, node);
  }
  const newest = new Set(latest.values());
  const anchors = candidates.flatMap(node => {
    const rect = box(node);
    return inView(rect) ? [{ node, top: rect.top, seq: rect.top >= top && newest.has(node) ? Number(node.dataset.seq) : 0 }] : [];
  });
  const preferredRect = preferred && box(preferred);
  const preferredAnchor = inView(preferredRect) ? { node: preferred, top: preferredRect.top } : null;
  const parents = new Map(), rows = new Map();
  if (!reduced && motion) for (const node of cards) {
    if (!inDossier(node) || node.dataset.windowReference !== undefined) continue;
    const rect = box(node);
    if (!rect?.height) continue;
    const parent = node.parentElement;
    if (!parents.has(parent)) parents.set(parent, [...parent.children]);
    rows.set(node, { rect, ghost: inView(rect) ? node.cloneNode(true) : null });
  }
  return { list, doc, view, anchors, parents, rows, reduced, preferred: preferredAnchor, replyOpening, readingAfterScroll };
}

export function recordFoldAnchor({ list, anchors, preferred, replyOpening }, folded = new Set()) {
  const stays = anchors.filter(({ node }) => !folded.has(node.dataset.id) && list.contains(node) && box(node)?.height > 0);
  for (const anchor of [preferred, replyOpening]) {
    if (anchor && list.contains(anchor.node) && box(anchor.node)?.height > 0) return anchor;
  }
  return stays.reduce((newest, saved) => saved.seq > (newest?.seq ?? 0) ? saved : newest, null) ?? stays[0];
}

export function recordToggle(doc) {
  const button = doc.createElement('button'), label = doc.createElement('span');
  button.type = 'button';
  button.className = 'stack-earlier stack-record-toggle';
  button.setAttribute('aria-label', 'Record');
  label.className = 'stack-record-label';
  label.textContent = 'Record';
  button.append(label);
  return button;
}

// The canonical cards are already in the Record. Temporary, inert copies
// fade in their previous slots, then their space closes over 260 ms.
export function animateRecordFolds(before, folded, adjust, current, interrupted, settled) {
  if (!before || !folded.size) return null;
  const { list, doc, view, parents, rows, reduced } = before;
  let anchor = recordFoldAnchor(before, folded);
  const keep = (top = anchor?.top) => { if (anchor && current() && box(anchor.node)?.height > 0) adjust(anchor.node, top); };
  if (reduced || !list.animate) { keep(); return null; }
  const slots = [];
  for (const [parent, children] of parents) {
    if (!list.contains(parent)) continue;
    let next = null;
    for (const node of children.reverse()) {
      const row = folded.has(node.dataset.id) && rows.get(node);
      if (!row) {
        if (node.parentElement === parent) next = node;
        continue;
      }
      const { rect, ghost } = row;
      const slot = doc.createElement('div');
      slot.className = 'record-fold-space';
      slot.setAttribute('aria-hidden', 'true');
      slot.inert = true;
      slot.style.height = rect.height + 'px';
      if (ghost) {
        for (const part of [ghost, ...ghost.querySelectorAll('[id],[data-id],[data-seq],[data-dossier-ask]')]) {
          for (const name of ['id', 'data-id', 'data-seq', 'data-dossier-ask']) part.removeAttribute(name);
        }
        ghost.style.margin = '0';
        slot.append(ghost);
        ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CLOSE_HOLD, fill: 'forwards' });
      }
      parent.insertBefore(slot, next);
      slots.push({ slot, height: rect.height });
      next = slot;
    }
  }
  keep();
  if (!slots.length) return null;
  // scrollIntoView and assistive scrolling need not start with a gesture.
  // When the reader moves, close the remaining space against their new row.
  // A panel above the feed can also change scrollY while preserving
  // this exact reading point. Let the animation continue in that case.
  let keptY = before.readingAfterScroll && view.scrollY;
  const moved = () => before.readingAfterScroll && keptY !== view.scrollY &&
    !(anchor && Math.abs(box(anchor.node)?.top - anchor.top) <= 1);
  let frame = 0, start = null, finished = false;
  const finish = (completed = false) => {
    if (finished) return;
    finished = true;
    view.cancelAnimationFrame(frame);
    const scrolled = moved();
    if (scrolled && current()) anchor = { node: before.readingAfterScroll() };
    const actualTop = (scrolled || interrupted()) && box(anchor?.node)?.top;
    for (const { slot } of slots) slot.remove();
    keep(typeof actualTop === 'number' ? actualTop : anchor?.top);
    settled?.(completed);
  };
  const step = now => {
    start ??= now;
    const elapsed = now - start;
    if (!current() || interrupted() || moved()) {
      finish();
      return;
    }
    if (elapsed >= CLOSE_HOLD + CLOSE_SLIDE) {
      finish(true);
      return;
    }
    if (elapsed > CLOSE_HOLD) {
      const remaining = (1 - (elapsed - CLOSE_HOLD) / CLOSE_SLIDE) ** 3;
      for (const { slot, height } of slots) slot.style.height = height * remaining + 'px';
    }
    keep();
    if (before.readingAfterScroll) keptY = view.scrollY;
    frame = view.requestAnimationFrame(step);
  };
  frame = view.requestAnimationFrame(step);
  return finish;
}
