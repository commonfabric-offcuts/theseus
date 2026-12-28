const trays = new WeakMap();
const limit = 3;
const gap = 8;
const clock = { setTimeout: (run, delay) => setTimeout(run, delay), clearTimeout: timer => clearTimeout(timer) };

function positionTray(tray, doc, host) {
  const win = doc.defaultView;
  const local = host !== doc.body;
  const windows = local ? null : doc.getElementById('message-windows');
  const phone = win.matchMedia('(max-width:760px)');
  const sendButton = local ? host.querySelector('.compose-send') : doc.getElementById('inline-send');
  const sheet = doc.getElementById('new-message-sheet');
  const writing = local && host !== sheet ? host.querySelector('#reader-composer') : sheet;
  const feed = sheet?.parentElement;
  const positionProperties = ['--toast-right', '--toast-bottom', '--toast-width'];
  let panel, frame, reservation, directComposer, warningPage, tagSheet;
  const schedule = () => { frame ??= win.requestAnimationFrame(place); };
  const sizes = new win.ResizeObserver(schedule);
  const moves = new win.MutationObserver(schedule);
  const children = new win.MutationObserver(schedule);
  sizes.observe(tray);
  if (windows) children.observe(windows, { childList: true });
  children.observe(tray, { childList: true });
  // A phone menu can open or close while a page notice is still visible.
  children.observe(host, { childList: true });
  if (local) sizes.observe(host);
  if (sendButton) sizes.observe(sendButton);
  if (writing && writing !== host) sizes.observe(writing);
  win.addEventListener('scroll', schedule, true);
  win.addEventListener('resize', schedule);
  win.visualViewport?.addEventListener('resize', schedule);
  win.visualViewport?.addEventListener('scroll', schedule);

  // At rest the sheet already occupies its own height in the feed. When
  // raised, its holder does. Reserve only the notice and its two gaps.
  function reserve(node, pixels) {
    if (node !== reservation) {
      reservation?.style.removeProperty('--phone-notice-room');
      if (feed && !local) {
        if (node) sizes.observe(feed);
        else sizes.unobserve(feed);
      }
      reservation = node;
    }
    if (node && node.style.getPropertyValue('--phone-notice-room') !== pixels + 'px') {
      node.style.setProperty('--phone-notice-room', pixels + 'px');
    }
  }

  function place() {
    frame = null;
    const next = windows?.querySelector('.for-you-window');
    if (next !== panel) {
      if (panel) sizes.unobserve(panel);
      moves.disconnect();
      panel = next;
      if (panel) {
        sizes.observe(panel);
        moves.observe(panel, { attributes: true, attributeFilter: ['style', 'hidden', 'data-folded'] });
      }
    }

    const inset = parseFloat(win.getComputedStyle(doc.documentElement).fontSize) || 16;
    const set = (name, value) => {
      const pixels = value + 'px';
      if (tray.style.getPropertyValue(name) !== pixels) tray.style.setProperty(name, pixels);
    };
    const height = () => Math.max(tray.scrollHeight, tray.offsetHeight);
    // A page notice can outlive the action. Keep the whole composer clear,
    // including its first row above Send, as the feed moves underneath.
    const pageNotice = tray.querySelector('.page-toast');
    const tags = pageNotice && phone.matches ? host.querySelector(':scope > .dossier-tag-picker.menu-sheet') : null;
    if (tags !== tagSheet) {
      if (tagSheet) sizes.unobserve(tagSheet);
      tagSheet = tags;
      if (tagSheet) sizes.observe(tagSheet);
    }
    // A late topic summary can move the whole feed under a phone warning
    // without resizing the sheet or Send. Stop watching when it goes away.
    const page = !local && phone.matches && tray.querySelector('.draft-save-warning')
      ? doc.getElementById('main') : null;
    if (page !== warningPage) {
      if (warningPage) sizes.unobserve(warningPage);
      warningPage = page;
      if (page) sizes.observe(page);
    }
    // A body tray can predate the DM view or outlive its composer.
    const pill = pageNotice && phone.matches && !local
      ? doc.querySelector('#messages[data-direct] #inline-composer') : null;
    if (pill !== directComposer) {
      if (directComposer) sizes.unobserve(directComposer);
      directComposer = pill;
      if (directComposer) sizes.observe(directComposer);
    }
    const composer = pageNotice && writing?.getBoundingClientRect();
    const button = sendButton?.getBoundingClientRect();
    const send = composer?.width && composer.height &&
      Math.max(composer.top, win.innerHeight - composer.bottom) >= (button?.height || 0) + gap + inset
      ? composer : button;
    const avoidsSend = (right, bottom) => {
      if (!send?.width || !send.height) return true;
      const x = win.innerWidth - right, y = win.innerHeight - bottom;
      return x <= send.left || x - tray.offsetWidth >= send.right ||
        y <= send.top || y - height() >= send.bottom;
    };
    const top = local ? Math.max(inset, host.getBoundingClientRect().top + inset) : inset;
    const placeAt = (right, bottom, available = win.innerHeight - top - bottom) => {
      set('--toast-right', right);
      set('--toast-bottom', bottom);
      const scroll = height() > available;
      tray.toggleAttribute('data-scroll', scroll);
      if (scroll) set('--toast-max-height', Math.max(0, available));
      else tray.style.removeProperty('--toast-max-height');
    };
    const placeClearOfSend = (right, bottom) => {
      if (avoidsSend(right, bottom)) return placeAt(right, bottom);
      const above = win.innerHeight - send.top + gap;
      const aboveRoom = win.innerHeight - top - above;
      const belowRoom = win.innerHeight - bottom - send.bottom - gap;
      if (height() <= aboveRoom || aboveRoom >= belowRoom) return placeAt(right, above);
      // Keep the corner and limit the scrollport to the space under Send.
      return placeAt(right, bottom, belowRoom);
    };
    const update = tray.querySelector('[data-reload]');
    // A reload row can be wider than the For you panel or the dialog.
    const fitRight = edge => update ? Math.min(edge, win.innerWidth - inset - tray.offsetWidth) : edge;
    const reload = update && phone.matches && sheet && (!local || host === sheet);
    const raised = local && reload;
    const visibleTop = win.visualViewport?.offsetTop ?? 0;
    const visibleBottom = win.visualViewport
      ? Math.round(win.visualViewport.offsetTop) + Math.round(win.visualViewport.height) : win.innerHeight;
    // Leave the 9rem writing box intact. On very short screens wait until
    // the row fits below the pinned bar with room for the feed footer.
    const bar = raised && doc.querySelector('.topic-header-bar[data-pinned]');
    const clearTop = bar ? Math.max(visibleTop, bar.getBoundingClientRect().bottom) + 2 * inset : visibleTop;
    const defer = raised && visibleBottom - host.getBoundingClientRect().height - gap - clearTop < update.offsetHeight;
    tray.toggleAttribute('data-defer-reload', !!defer);
    // Retain the measured height for the composer while deferred, without
    // reserving an invisible row at the end of the feed.
    reserve(reload ? (raised && !defer ? feed : sheet) : null, reload ? height() + 2 * gap : 0);
    // Refusing a tag keeps the sheet open for correction. Its explanation
    // and matching chips can change the height between attempts.
    if (tagSheet) {
      const above = tagSheet.getBoundingClientRect().top - gap;
      tray.style.removeProperty('--toast-width');
      return placeAt(inset, win.innerHeight - above, above - visibleTop - inset);
    }
    const placeAbove = (box, edge) => {
      // The open phone sheet is fixed to the visible bottom. WebKit can
      // still report its old scroll offset while the feed gets shorter after
      // a keyboard pan. Match the rounded viewport used by trackKeyboard.
      const above = (raised ? visibleBottom - box.height : box.top) - gap;
      // Above the raised sheet the top inset is optional. If several
      // notices need to scroll, keep their scrollport outside the writing.
      const room = above - visibleTop - (raised ? 0 : inset);
      if (!box.height || (raised ? room <= 0 : room < height()) || (reload && above > visibleBottom)) return false;
      placeAt(edge, win.innerHeight - above, room);
      return true;
    };
    if (local) {
      const { right, bottom, width } = host.getBoundingClientRect();
      const edge = fitRight(Math.max(inset, win.innerWidth - right + inset));
      const base = Math.max(inset, win.innerHeight - bottom + inset);
      set('--toast-width', Math.max(0, width - inset * 2));
      if (reload || (pageNotice && host === sheet) || tray.querySelector('.draft-move-notice')) {
        // Keep the writing and actions visible during the Undo window.
        // A full-height Wiki may only have space above its sticky footer.
        if (placeAbove(host.getBoundingClientRect(), edge)) return;
        const footer = host.querySelector('.new-wiki-actions');
        if (footer) return placeAt(edge, win.innerHeight - footer.getBoundingClientRect().top + gap);
      }
      placeClearOfSend(edge, base);
      return;
    }
    if (!panel || panel.hidden || phone.matches) {
      for (const name of positionProperties) tray.style.removeProperty(name);
      if (reload && placeAbove(sheet.getBoundingClientRect(), inset)) return;
      const base = parseFloat(win.getComputedStyle(tray).bottom);
      // In a direct message the Send circle sits inside the sticky writing pill.
      const box = directComposer?.getBoundingClientRect();
      if (box?.height && box.top > inset && box.top < win.innerHeight)
        return placeAt(inset, Math.max(base, win.innerHeight - box.top + inset / 2));
      placeClearOfSend(inset, reload ? Math.max(base, win.innerHeight - visibleBottom + inset) : base);
      return;
    }

    const box = panel.getBoundingClientRect();
    const width = Math.min(box.width, win.innerWidth - inset * 2);
    const right = win.innerWidth - box.right;
    const aligned = fitRight(right);
    const above = win.innerHeight - box.top + gap;
    const beside = win.innerHeight - box.bottom;
    set('--toast-width', width);
    if (box.top - gap - height() >= inset && avoidsSend(aligned, above)) {
      placeAt(aligned, above);
      return;
    }
    const leftRoom = box.left - gap - inset, rightRoom = win.innerWidth - box.right - gap - inset;
    for (const [room, left] of [[leftRoom, true], [rightRoom, false]]) {
      if (room < 120 || (update && room < tray.offsetWidth)) continue;
      set('--toast-width', Math.min(width, room));
      const edge = left ? win.innerWidth - box.left + gap : right - gap - tray.offsetWidth;
      const bottom = Math.max(inset, Math.min(beside, win.innerHeight - inset - height()));
      if (avoidsSend(edge, bottom)) {
        placeAt(edge, bottom);
        return;
      }
    }
    set('--toast-width', width);
    const below = beside - gap - height();
    if (below >= inset && avoidsSend(aligned, below)) {
      placeAt(aligned, below);
      return;
    }
    // A window expanded to the viewport can leave no space outside it.
    // Keep the actions reachable in the corner until the window moves.
    placeClearOfSend(inset, inset);
  }

  schedule();
  return () => {
    if (frame != null) win.cancelAnimationFrame(frame);
    win.removeEventListener('resize', schedule);
    win.visualViewport?.removeEventListener('resize', schedule);
    win.visualViewport?.removeEventListener('scroll', schedule);
    win.removeEventListener('scroll', schedule, true);
    reserve(null);
    sizes.disconnect();
    moves.disconnect();
    children.disconnect();
  };
}

function bucketFor(doc, host) {
  let page = trays.get(doc);
  if (!page) trays.set(doc, page = new Map());
  let bucket = page.get(host);
  if (bucket && host.contains(bucket.tray)) return bucket;
  // In-place navigation can clear the body's children while keeping the body.
  bucket?.retire();
  const tray = doc.createElement('div');
  tray.className = 'toast-tray';
  if (host !== doc.body) tray.dataset.local = '';
  host.append(tray);
  const win = doc.defaultView;
  const stop = win?.requestAnimationFrame && win.ResizeObserver && win.MutationObserver
    ? positionTray(tray, doc, host) : null;
  bucket = {
    tray, shown: [], waiting: [],
    layer() {
      if (!tray.showPopover) return;
      const elevated = this.shown.some(entry => entry.topLayer);
      if (elevated && !tray.hasAttribute('popover')) {
        tray.setAttribute('popover', 'manual');
        tray.showPopover();
      } else if (!elevated && tray.hasAttribute('popover')) {
        tray.hidePopover();
        tray.removeAttribute('popover');
      }
    },
    retire() {
      const entries = [...this.shown.splice(0), ...this.waiting.splice(0)];
      this.close();
      for (const entry of entries) entry.dismiss();
    },
    close() {
      if (page.get(host) !== this) return;
      win?.removeEventListener?.('pagehide', retire);
      stop?.();
      tray.remove();
      page.delete(host);
    },
  };
  const retire = () => bucket.retire();
  page.set(host, bucket);
  win?.addEventListener?.('pagehide', retire, { once: true });
  return bucket;
}

// A docked reader can host its own menu and tray, but it shares the
// page's layer. Only a modal dialog separates it from surrounding notices.
function toastLayer(doc, host) {
  if (host === doc.body || !doc.defaultView?.HTMLDialogElement) return host;
  return host.closest('dialog:modal') ?? doc.body;
}

export function dismissMenuUndos(doc, host) {
  const page = trays.get(doc);
  if (!page) return;
  const layer = toastLayer(doc, host);
  for (const [owner, bucket] of page) {
    if (toastLayer(doc, owner) !== layer) continue;
    // Removing a row can promote a queued one, which goes through show below.
    for (const entry of [...bucket.shown]) entry.menuOpened();
  }
}

export function activeToastScope(doc) {
  return (doc.defaultView?.HTMLDialogElement && doc.activeElement?.closest?.('dialog:modal')) ?? doc.querySelector?.('dialog:modal') ?? doc.body;
}

export function mountToast(doc, notice, { duration, tone = 'done', undo = false, persistent = false,
  topLayer = false, host = activeToastScope(doc), followClose = true, expire, removed = () => {},
  whenShown, now = Date.now, timers = clock } = {}) {
  let remaining = duration, began, timer, bucket, active = true, held = false, over = false, focused = false;
  notice.dataset.tone = tone;

  const listeners = [
    ['pointerenter', () => { over = true; updateClock(); }],
    ['pointerleave', () => { over = false; updateClock(); }],
    ['focusin', () => { focused = true; updateClock(); }],
    ['focusout', event => { focused = Boolean(event.relatedTarget && notice.contains(event.relatedTarget)); updateClock(); }],
  ];
  for (const [event, run] of listeners) notice.addEventListener(event, run);

  const dismissible = () => undo && !persistent && notice.dataset.tone !== 'trouble';
  function menuOpen() {
    const layer = toastLayer(doc, host);
    for (const menu of layer.querySelectorAll?.('.message-menu-list') ?? []) {
      // A dialog loses [open] before its close handler removes the menu.
      if (menu.closest('dialog:not([open])')) continue;
      if (toastLayer(doc, menu.closest('dialog[open]') ?? doc.body) === layer) return true;
    }
    return false;
  }
  const entry = {
    topLayer,
    menuOpened() {
      if (!dismissible()) return;
      // A pressed Undo still owns its work. Detach the view without
      // firing removed or starting an expiry while that work is pending.
      if (held) leave();
      else entry.evict();
    },
    protected: () => persistent || notice.dataset.tone === 'trouble' || held || focused || over,
    show(tray) {
      tray.append(notice);
      over = false;
      focused = Boolean(doc.activeElement && notice.contains(doc.activeElement));
      updateClock();
      const show = whenShown;
      whenShown = null;
      show?.();
      // A queued offer or a late pin receipt can arrive under an open
      // menu. Let the caller store its dismiss handle before retiring it.
      if (dismissible() && menuOpen()) {
        queueMicrotask(() => {
          if (bucket?.shown.includes(entry) && menuOpen()) entry.menuOpened();
        });
      }
    },
    dismiss,
    evict() {
      dismiss();
      // Lifecycle cleanup keeps its own deadline when the button leaves early.
      if (expire && Number.isFinite(remaining)) timers.setTimeout(expire, remaining);
    },
  };
  const returnToPage = () => move(doc.body);
  function stopClock() {
    if (timer === undefined) return;
    timers.clearTimeout(timer);
    timer = undefined;
    remaining = Math.max(0, remaining - (now() - began));
  }
  function updateClock() {
    if (held || over || focused || !bucket?.shown.includes(entry)) {
      stopClock();
      return;
    }
    if (!Number.isFinite(remaining) || timer !== undefined) return;
    began = now();
    timer = timers.setTimeout(() => {
      dismiss();
      expire?.();
    }, remaining);
  }
  function leave() {
    if (!bucket) return;
    if (followClose && host !== doc.body) host.removeEventListener('close', returnToPage);
    stopClock();
    const { shown, waiting, tray } = bucket;
    for (const rows of [shown, waiting]) {
      const index = rows.indexOf(entry);
      if (index >= 0) rows.splice(index, 1);
    }
    notice.remove();
    if (shown.length < limit && waiting.length && host.contains(tray)) {
      const next = waiting.shift();
      shown.push(next);
      next.show(tray);
    }
    if (shown.length) bucket.layer();
    else if (waiting.length) bucket.retire();
    else bucket.close();
    bucket = null;
  }
  function move(nextHost) {
    if (!active || (bucket && nextHost === host && host.contains(bucket.tray))) return;
    leave();
    host = nextHost;
    bucket = bucketFor(doc, host);
    if (followClose && host !== doc.body) host.addEventListener('close', returnToPage, { once: true });
    if (bucket.shown.length === limit) {
      const oldest = bucket.shown.find(row => !row.protected());
      if (oldest) {
        // Admit this row before dismiss promotes an older queued row.
        bucket.waiting.unshift(entry);
        oldest.evict();
        return;
      }
      if (!undo && !entry.protected()) { dismiss(); return; }
      bucket.waiting.push(entry);
    } else {
      bucket.shown.push(entry);
      entry.show(bucket.tray);
      bucket.layer();
    }
  }
  function dismiss() {
    if (!active) return;
    active = false;
    leave();
    for (const [event, run] of listeners) notice.removeEventListener?.(event, run);
    removed();
  }
  move(host);
  return {
    dismiss, move,
    pause() { held = true; updateClock(); },
    resume() {
      held = false;
      if (active && !bucket) move(activeToastScope(doc));
      else updateClock();
    },
  };
}
