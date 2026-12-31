// Store an identity and a viewport coordinate, never a message body, draft
// or an unverified response. Browser history owns one position per visit.
export function readingPlace(host, bootstrap, topic, signal) {
  const doc = host.ownerDocument, win = doc.defaultView;
  const address = win.location.href;
  const scope = JSON.stringify([bootstrap.instance_id, bootstrap.actor, topic, address]);
  const saved = win.history.state?.clew;
  const draft = win.history.state?.clewReply;
  const replyId = draft?.scope === scope && typeof draft.id === 'string' ? draft.id : null;
  // A reader may scroll away from a draft. Back must restore the reply
  // independently, even if a new reply arrived in the meantime.
  function rememberReply(id) {
    if (!id || win.location.href !== address || signal.aborted) return;
    // Chromium can reuse this state on a same-URL reload before the
    // pagehide write. A default reply target is not a reading position.
    const state = { ...win.history.state, clewReply: { scope, id } };
    if (!cover.hidden && !state.clew) state.clew = coverPlace(id);
    try { win.history.replaceState(state, ''); }
    catch { /* The journal still owns the draft when history is unavailable. */ }
  }
  const resume = saved?.scope === scope && typeof saved.id === 'string' && Number.isFinite(saved.top) ? saved : null;
  const bottom = doc.getElementById('reading-space'), adjust = doc.getElementById('reading-adjust');
  const cover = doc.getElementById('thread-cover'), held = doc.getElementById('held');
  let anchor, timer, queued, restoredY, restoring = false;
  // When reading a cover, save the page offset instead of making the
  // first message resist the cover growing or shrinking above it.
  function coverPosition() {
    if (cover.parentElement.id !== 'cover-home') return null;
    const box = (cover.hidden ? adjust : cover).getBoundingClientRect();
    const top = held.hidden ? 0 : held.firstElementChild.getBoundingClientRect().bottom;
    return box.bottom > top && box.top < win.innerHeight
      ? { coverY: win.scrollY, hadCover: !cover.hidden } : null;
  }
  function coverPlace(id) {
    const position = coverPosition();
    return id && position?.hadCover ? { scope, id, top: 0, ...position } : null;
  }
  const row = id => id && host.querySelector('[data-id="' + win.CSS.escape(id) + '"] .message-words');
  const visible = (inset = 0) => {
    for (const card of host.children) {
      if (card.hidden || !card.dataset.id) continue;
      const box = card.querySelector('.message-words').getBoundingClientRect();
      if (box.top >= win.innerHeight) break;
      if (box.bottom > inset && box.height > 0) return { scope, id: card.dataset.id, top: box.top, ...coverPosition() };
    }
    return null;
  };
  function remember() {
    win.clearTimeout(timer);
    if (signal.aborted || !host.isConnected || !host.childElementCount ||
        win.location.href !== address) return;
    const place = visible() ?? coverPlace(win.history.state?.clewReply?.id);
    if (place) {
      try { win.history.replaceState({ ...win.history.state, clew: place }, ''); }
      catch { /* WebKit can throttle history writes on long scrolls. */ }
    }
  }
  function restore(place) {
    if (Number.isFinite(place?.coverY) && (place.hadCover || !cover.hidden)) {
      bottom.style.height = adjust.style.height = '';
      if (win.scrollY !== place.coverY) win.scrollTo({ top: place.coverY, behavior: 'instant' });
      return true;
    }
    const words = row(place?.id);
    if (!words || !words.getClientRects().length) return false;
    // Clearing a previously needed spacer can clamp scrollY. Read the
    // coordinate after layout and give even a one-screen thread room.
    bottom.style.height = adjust.style.height = '';
    const desired = win.scrollY + words.getBoundingClientRect().top - place.top;
    const scroll = Math.max(0, Math.ceil(desired));
    const fraction = scroll - desired;
    if (fraction > 0) adjust.style.height = fraction + 'px';
    // min-height: 100dvh can hide unused space in a short thread.
    // Measure from the spacer itself instead of the document minimum.
    const extra = scroll + win.innerHeight - (win.scrollY + bottom.getBoundingClientRect().top);
    if (extra > 0) bottom.style.height = (extra + 1) + 'px';
    win.scrollTo({ top: scroll, behavior: 'instant' });
    restoredY = win.scrollY;
    anchor = place;
    return true;
  }
  function moved() {
    // scrollTo dispatches its scroll event later. A header or font can
    // change size in that same frame. Keep the original reading line
    // until the reader actually scrolls away from the restored offset.
    if (queued || restoring || win.scrollY === restoredY) return;
    queued = win.requestAnimationFrame(() => {
      queued = null;
      if (win.scrollY === restoredY) return;
      restoredY = undefined;
      anchor = visible();
      win.clearTimeout(timer);
      timer = win.setTimeout(remember, 400);
    });
  }
  const resize = new win.ResizeObserver(() => {
    if (queued || !anchor || signal.aborted) return;
    const words = row(anchor.id);
    if (words && Math.abs(words.getBoundingClientRect().top - anchor.top) > .01) restore(anchor);
  });
  function settled() {
    win.cancelAnimationFrame(queued);
    queued = null;
    restoredY = win.scrollY;
    resize.disconnect();
    for (const node of [doc.querySelector('#clew > header'), doc.getElementById('thread-title'),
      doc.getElementById('thread-people'), cover, ...host.children]) resize.observe(node);
    anchor = visible();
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
    resume, visible, remember, replyId, rememberReply, settled,
    paint(render, initial = false, target = null, pin = undefined) {
      const place = initial ? resume : pin === undefined ? visible() : pin;
      restoring = true;
      try {
        const result = render();
        if (!restore(place) && initial) {
          if (target) row(target)?.scrollIntoView({ block: 'center', behavior: 'instant' });
          else win.scrollTo({ top: 0, behavior: 'instant' });
        }
        settled();
        return result;
      } finally { restoring = false; }
    },
  };
}
