// The page minimum can hide unused space below a short thread. Measure
// from the spacer itself, keeping any room already reserved for this visit.
export function reserveScroll(bottom, delta) {
  const { top, height } = bottom.getBoundingClientRect();
  const needed = bottom.ownerDocument.defaultView.innerHeight + delta - top;
  if (needed > height) bottom.style.height = (needed + 1) + 'px';
}

// Store an identity and a viewport coordinate, never a message body, draft
// or an unverified response. Browser history owns one position per visit.
export function readingPlace(host, bootstrap, topic, signal, incoming) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const address = win.location.href;
  const scope = JSON.stringify([bootstrap.instance_id, bootstrap.actor, topic, address]);
  const saved = incoming ? { ...incoming, scope } : win.history.state?.clew;
  const draft = win.history.state?.clewReply;
  const replyId = draft?.scope === scope && typeof draft.id === 'string' ? draft.id : null;
  // A reader may scroll away from a draft. Back must restore the reply
  // independently, even if a new reply arrived in the meantime.
  function rememberReply(id) {
    if (!id || win.location.href !== address || signal.aborted) return;
    // Chromium can reuse this state on a same-URL reload before the
    // pagehide write. A default reply target is not a reading position.
    const state = { ...win.history.state, clewReply: { scope, id } };
    if ((!cover.hidden || questions.childElementCount) && !state.clew) state.clew = coverPlace(id);
    try { win.history.replaceState(state, ''); }
    catch { /* The journal still owns the draft when history is unavailable. */ }
  }
  const resume = saved?.scope === scope && typeof saved.id === 'string' && Number.isFinite(saved.top) ? saved : null;
  const bottom = doc.getElementById('reading-space'), adjust = doc.getElementById('reading-adjust');
  const cover = doc.getElementById('thread-cover'), held = doc.getElementById('held');
  const page = doc.getElementById('clew');
  const questions = doc.getElementById('thread-asks'), home = doc.getElementById('cover-home');
  let anchor, pinned, timer, queued, restoredY, restoring = false;
  // When reading a cover, save the page offset instead of making the
  // first message resist the cover growing or shrinking above it.
  function coverPosition() {
    if (!home.contains(questions)) return null;
    const hasQuestions = questions.childElementCount > 0;
    const box = (cover.hidden ? hasQuestions ? questions : adjust : cover).getBoundingClientRect();
    const top = held.hidden ? 0 : held.firstElementChild.getBoundingClientRect().bottom;
    const start = hasQuestions ? questions.getBoundingClientRect().top : box.top;
    return box.bottom > top && start < win.innerHeight
      ? { coverY: win.scrollY, hadCover: !cover.hidden || hasQuestions } : null;
  }
  function coverPlace(id) {
    const position = coverPosition();
    return id && position?.hadCover ? { scope, id, top: 0, ...position } : null;
  }
  const row = id => id && host.querySelector('[data-id="' + win.CSS.escape(id) + '"] .message-words');
  const visible = (inset = 0) => {
    let edge;
    for (const card of host.children) {
      if (card.hidden || !card.dataset.id) continue;
      const box = card.querySelector('.message-words').getBoundingClientRect();
      if (box.top >= win.innerHeight) break;
      if (box.bottom <= inset || !box.height) continue;
      const place = { scope, id: card.dataset.id, top: box.top, ...coverPosition() };
      // The previous row can leave just its scroll margin on screen.
      // Prefer a readable line when an optional page fills in between.
      if (Math.min(box.bottom, win.innerHeight) - Math.max(box.top, inset) >= Math.min(24, box.height)) return place;
      edge ??= place;
    }
    return edge ?? null;
  };
  // A sparse preview can leave an earlier card readable above the saved
  // line. Keep the restored line through refills until the viewport moves.
  // Check the offset too: scroll events are delivered after scrollTo.
  function heldLine() {
    if (!pinned || anchor !== pinned) return null;
    if (win.scrollY === restoredY) return pinned;
    // Shorter cards below can force the viewport back to the new end.
    // scrollHeight and clientHeight round to whole CSS pixels.
    const root = doc.scrollingElement;
    const end = root && root.scrollHeight - root.clientHeight;
    return root && end < restoredY && win.scrollY < restoredY && win.scrollY >= end - 1
      ? pinned : null;
  }
  const readingLine = () => heldLine() ?? visible();
  function remember() {
    win.clearTimeout(timer);
    if (signal.aborted || !host.isConnected || !host.childElementCount ||
        win.location.href !== address) return;
    const place = readingLine() ?? coverPlace(win.history.state?.clewReply?.id);
    if (place) {
      try { win.history.replaceState({ ...win.history.state, clew: place }, ''); }
      catch { /* WebKit can throttle history writes on long scrolls. */ }
    }
  }
  // A background page, an idle fold and a live arrival can all insert
  // height above a draft. Scrolling away hands the anchor back to the text.
  function writing() {
    const reply = doc.getElementById('reply');
    if (reply.closest('dialog') || !reply.contains(doc.activeElement)) return;
    const field = reply.querySelector('textarea');
    if (!field) return;
    const { top, bottom } = field.getBoundingClientRect();
    const viewport = win.visualViewport, offset = viewport?.offsetTop ?? 0;
    if (bottom > offset && top < offset + (viewport?.height ?? win.innerHeight)) return { field, top };
  }
  function restore(place, node = row(place?.id)) {
    if (Number.isFinite(place?.coverY) && (place.hadCover || !cover.hidden || questions.childElementCount)) {
      bottom.style.height = '';
      if (win.scrollY !== place.coverY) win.scrollTo({ top: place.coverY, behavior: 'instant' });
      return true;
    }
    if (!node || !node.getClientRects().length) return false;
    // Clearing a previously needed spacer can clamp scrollY. Read the
    // coordinate after layout and give even a one-screen thread room.
    bottom.style.height = '';
    // Retrying below the fold can repaint without moving the anchor.
    // Keep the top spacer in that case so returning to the divider
    // after the click leaves it at the same position.
    if (adjust.style.height && node.getBoundingClientRect().top === place.top) return true;
    adjust.style.height = '';
    const desired = win.scrollY + node.getBoundingClientRect().top - place.top;
    const scroll = Math.max(0, Math.ceil(desired));
    const fraction = scroll - desired;
    if (fraction > 0) adjust.style.height = fraction + 'px';
    reserveScroll(bottom, scroll - win.scrollY);
    win.scrollTo({ top: scroll, behavior: 'instant' });
    restoredY = win.scrollY;
    return true;
  }
  function moved() {
    // scrollTo dispatches its scroll event later. A header or font can
    // change size in that same frame. Keep the original reading line
    // until the reader actually scrolls away from the restored offset.
    if (queued || restoring || win.scrollY === restoredY) return;
    if (heldLine()) return resized();
    queued = win.requestAnimationFrame(() => {
      queued = null;
      if (win.scrollY === restoredY) return;
      restoredY = undefined;
      anchor = visible();
      win.clearTimeout(timer);
      timer = win.setTimeout(remember, 400);
    });
  }
  function resized() {
    // Changing the title editor's height must not scroll the field under a held header.
    if (queued || !anchor || signal.aborted || page?.hasAttribute('data-thread-renaming')) return;
    if (anchor === pinned && !heldLine()) return;
    const words = row(anchor.id);
    if (words && Math.abs(words.getBoundingClientRect().top - anchor.top) > .01) restore(anchor);
  }
  const resize = new win.ResizeObserver(resized);
  function settled(preferred, picture) {
    win.cancelAnimationFrame(queued);
    queued = null;
    restoredY = win.scrollY;
    resize.disconnect();
    for (const node of [doc.querySelector('#clew > header'), doc.getElementById('thread-title'),
      doc.getElementById('thread-people'), cover, questions, ...host.children]) resize.observe(node);
    // A picture within this message scrolls the sentence below it into
    // place. Keep the resulting message offset through the next refill.
    const words = preferred && picture && row(preferred.id);
    pinned = words && words.contains(picture)
      ? { ...preferred, top: words.getBoundingClientRect().top } : preferred;
    anchor = pinned ?? visible();
  }
  win.addEventListener('scroll', moved, { signal, passive: true });
  win.addEventListener('pagehide', remember, { capture: true, signal });
  doc.addEventListener('click', event => {
    if (event.target.closest('a[href]')) remember();
  }, { capture: true, signal });
  signal.addEventListener('abort', () => {
    win.clearTimeout(timer);
    win.cancelAnimationFrame(queued);
    resize.disconnect();
    bottom.style.height = adjust.style.height = '';
  }, { once: true });
  return {
    resume, visible, remember, replyId, rememberReply, heldLine, settled,
    handoff(id) {
      const place = readingLine() ?? coverPlace(id);
      if (place) return { id: place.id, top: place.top, coverY: place.coverY, hadCover: place.hadCover };
    },
    paint(render, initial = false, target = null, pin = undefined) {
      const draft = initial ? null : writing();
      const place = initial ? resume : pin === undefined && !page?.hasAttribute('data-thread-renaming') ? readingLine() : pin;
      restoring = true;
      try {
        const result = render();
        // Use the same fractional offset and bottom clearance for both
        // anchors. settled() records the reading line after the final scroll.
        const restored = (draft && restore(draft, draft.field)) || restore(place);
        if (initial && !restored) {
          if (target) row(target)?.scrollIntoView({ block: 'center', behavior: 'instant' });
          else win.scrollTo({ top: 0, behavior: 'instant' });
        }
        const keep = restored && !draft && place && place === (initial ? resume : pinned);
        settled(keep && !Number.isFinite(place.coverY) ? place : null);
        return result;
      } finally { restoring = false; }
    },
  };
}
