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
    try { win.history.replaceState({ ...win.history.state, clewReply: { scope, id } }, ''); }
    catch { /* The journal still owns the draft when history is unavailable. */ }
  }
  const resume = saved?.scope === scope && typeof saved.id === 'string' && Number.isFinite(saved.top) ? saved : null;
  const bottom = doc.getElementById('reading-space'), adjust = doc.getElementById('reading-adjust');
  let anchor, timer, queued, restoredY, restoring = false;
  const row = id => id && host.querySelector('[data-id="' + win.CSS.escape(id) + '"] .message-words');
  const visible = () => {
    for (const card of host.children) {
      if (card.hidden || !card.dataset.id) continue;
      const box = card.querySelector('.message-words').getBoundingClientRect();
      if (box.top >= win.innerHeight) break;
      if (box.bottom > 0 && box.height > 0) return { scope, id: card.dataset.id, top: box.top };
    }
    return null;
  };
  function remember() {
    win.clearTimeout(timer);
    if (signal.aborted || !host.isConnected || !host.childElementCount ||
        win.location.href !== address) return;
    const place = visible();
    if (place) {
      try { win.history.replaceState({ ...win.history.state, clew: place }, ''); }
      catch { /* WebKit can throttle history writes on long scrolls. */ }
    }
  }
  // A background page, an idle fold and a live arrival can all insert
  // height above a draft. Scrolling away hands the anchor back to the text.
  function writing() {
    const reply = doc.getElementById('reply');
    if (!reply.contains(doc.activeElement)) return;
    const field = reply.querySelector('textarea');
    if (!field) return;
    const { top, bottom } = field.getBoundingClientRect();
    const viewport = win.visualViewport, offset = viewport?.offsetTop ?? 0;
    if (bottom > offset && top < offset + (viewport?.height ?? win.innerHeight)) return { field, top };
  }
  function restore(place, node = row(place?.id)) {
    if (!node || !node.getClientRects().length) return false;
    // Clearing a previously needed spacer can clamp scrollY. Read the
    // coordinate after layout and give even a one-screen thread room.
    bottom.style.height = adjust.style.height = '';
    const desired = win.scrollY + node.getBoundingClientRect().top - place.top;
    const scroll = Math.max(0, Math.ceil(desired));
    const fraction = scroll - desired;
    if (fraction > 0) adjust.style.height = fraction + 'px';
    // min-height: 100dvh can hide unused space in a short thread.
    // Measure from the spacer itself instead of the document minimum.
    const extra = scroll + win.innerHeight - (win.scrollY + bottom.getBoundingClientRect().top);
    if (extra > 0) bottom.style.height = (extra + 1) + 'px';
    win.scrollTo({ top: scroll, behavior: 'instant' });
    restoredY = win.scrollY;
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
      doc.getElementById('thread-people'), ...host.children]) resize.observe(node);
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
      const draft = initial ? null : writing();
      const place = initial ? resume : pin === undefined ? visible() : pin;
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
        settled();
        return result;
      } finally { restoring = false; }
    },
  };
}
