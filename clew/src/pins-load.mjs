import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { spokenNode } from '../../web/times.mjs';
import { loadMenus } from './menu-load.mjs';
import { pinKey } from './pin-targets.mjs';
export { pinKey } from './pin-targets.mjs';

const savedPinSummaries = new WeakMap();

export function pinTime(pin, doc) {
  const stamp = pin.edited_ms ?? (pin.kind === 'message' ? pin.sent_ms : null);
  if (!Number.isSafeInteger(stamp)) return null;
  const time = spokenNode(stamp, 'short', doc);
  time.title = (pin.edited_ms == null ? 'Sent ' : 'Edited ') + new Date(stamp).toLocaleString();
  return time;
}

// Delete retired keys first. Removing one pin must not detach the next
// button (and its focus), or move a retained iframe through the document.
export function syncPins(parent, pieces, patch) {
  const rows = new Map([...parent.children].map(row => [row.dataset.pin, row]));
  const keys = new Set(pieces.map(pinKey));
  for (const [key, row] of rows) if (!keys.has(key)) row.remove();
  let next = parent.firstElementChild;
  for (const pin of pieces) {
    const key = pinKey(pin), row = patch(pin, rows.get(key));
    if (row !== next) {
      row.dataset.pin = key;
      parent.insertBefore(row, next);
    }
    next = row.nextElementSibling;
  }
}

export function pinHeading(row, name, pin) {
  const title = pin.title || (pin.gone ? 'Link removed' : 'Pinned piece');
  if (name.textContent !== title) name.textContent = title;
  const old = row.querySelector('time'), time = pinTime(pin, row.ownerDocument);
  if (!time) old?.remove();
  else if (!old) row.append(time);
  else if (old.dateTime !== time.dateTime || old.title !== time.title) old.replaceWith(time);
}

function syncPinRows(list, pieces, previousPieces) {
  const previous = new Map(previousPieces?.map(pin => [pinKey(pin), pin]));
  let changed = previousPieces?.length !== pieces.length;
  syncPins(list, pieces, (pin, row) => {
    const old = row && previous.get(pinKey(pin));
    if (!row) {
      row = list.ownerDocument.createElement('button');
      row.type = 'button';
      row.className = 'pin-row';
      row.append(list.ownerDocument.createElement('span'));
    }
    if (!old || old.title !== pin.title || old.gone !== pin.gone ||
        old.sent_ms !== pin.sent_ms || old.edited_ms !== pin.edited_ms) {
      pinHeading(row, row.firstElementChild, pin);
      changed = true;
    }
    return row;
  });
  return changed;
}

export function restorePinSummary(page, session, topicId) {
  if (session.api.peopleChecking || page.hidden || session.windowView) return;
  const pieces = savedPinSummaries.get(session)?.get(topicId);
  if (!pieces?.length) return;
  const doc = page.ownerDocument;
  const list = doc.getElementById('pins-list'), rail = doc.getElementById('pins-rail'), entry = doc.getElementById('open-pins');
  list.hidden = false;
  syncPinRows(list, pieces);
  rail.hidden = !window.matchMedia('(min-width: 1200px)').matches;
  entry.hidden = false;
  entry.textContent = 'Pinned ' + pieces.length;
}

export function clearPinSummaries(page, session) {
  savedPinSummaries.delete(session);
  const doc = page.ownerDocument;
  const rail = doc.getElementById('pins-rail'), entry = doc.getElementById('open-pins');
  rail.hidden = entry.hidden = true;
  rail.style.minHeight = '';
  entry.textContent = 'Pinned';
  doc.getElementById('pins-list').replaceChildren();
}

// The rail needs only the summary. Keep body readers and media out of the
// first visit, even when the desktop has room to show every saved pin.
export function offerPins(page, signal, session, actions) {
  const { topicId, dismissMenus, cancelPendingSearch, place } = actions;
  const { api, bootstrap } = session, doc = page.ownerDocument;
  const get = id => doc.getElementById(id);
  const rail = get('pins-rail'), list = get('pins-list'), entry = get('open-pins');
  const small = rail.querySelector('[data-pins=small]'), large = rail.querySelector('[data-pins=large]');
  const tabs = page.querySelector('#topic-views .topic-tabs'), feed = tabs.querySelector('.open-feed');
  list.hidden = false;
  const desktop = window.matchMedia('(min-width: 1200px)');
  small.setAttribute('aria-expanded', 'true');
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden && page.dataset.topic === topicId;
  let summary = savedPinSummaries.get(session)?.get(topicId);
  let reading, owner, selected, view, afterClose, opener, undo, lastRemoval;

  async function savePin(pin, pinned) {
    const menus = await loadMenus();
    return menus.writePin(session, signal, current, topicId, pin, pinned);
  }

  function focusTopic() {
    const controls = [opener, get('thread-title'), get('new-thread'), feed];
    const focus = controls.find(node => node?.getClientRects().length && !node.disabled &&
      !node.closest('[hidden], [inert]') && getComputedStyle(node).visibility === 'visible');
    if (focus) focus.focus({ preventScroll: true });
    else {
      tabs.tabIndex = -1;
      tabs.focus({ preventScroll: true });
    }
  }

  function layout() {
    const count = summary?.length ?? 0;
    const held = !count && undo?.height;
    const hideRail = !desktop.matches || (!count && !held);
    const hideTab = !count && !owner;
    const focused = doc.activeElement;
    const paint = () => {
      rail.hidden = hideRail;
      entry.hidden = hideTab;
      rail.style.minHeight = held ? held + 'px' : '';
      entry.textContent = count ? 'Pinned ' + count : 'Pinned';
    };
    if (entry.hidden !== hideTab && !owner) place.paint(paint);
    else paint();
    if (hideRail && rail.contains(focused) || hideTab && entry === focused) focusTopic();
  }

  async function offerUndo(pin) {
    undo?.dismiss?.();
    const ticket = undo = { height: rail.hidden ? 0 : rail.getBoundingClientRect().height };
    const finish = () => {
      if (undo !== ticket) return;
      undo = null;
      if (current()) layout();
    };
    try {
      const { showPinUndo } = await loadMenus();
      if (!current() || undo !== ticket) return;
      ticket.dismiss = showPinUndo(doc, async () => {
        try {
          if (undo === ticket && await savePin(pin, true)) ticket.dismiss();
        } catch (error) {
          if (current()) get('reader-status').textContent = error.message;
        }
      }, finish);
    } catch { finish(); }
  }

  const dirty = new Set();
  const notebookIds = new Set(summary?.filter(pin => pin.kind === 'page').map(pin => pin.id));
  let timer;
  function refresh(hits) {
    if (!current()) return;
    for (const kind of hits) dirty.add(kind);
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (current()) void readSummary(true, true).catch(() => {});
    }, 100);
  }

  function paint(pieces) {
    const removed = lastRemoval;
    lastRemoval = null;
    if (!pieces.length && removed) void offerUndo(removed);
    const changed = syncPinRows(list, pieces, summary);
    // A deleted page is absent from the summary but can be restored
    // under its saved identity. Remember only IDs, for this visit.
    for (const pin of pieces) if (pin.kind === 'page') notebookIds.add(pin.id);
    summary = pieces;
    let topics = savedPinSummaries.get(session);
    if (!topics) savedPinSummaries.set(session, topics = new Map());
    topics.set(topicId, pieces);
    layout();
    if (changed) rail.dispatchEvent(new Event('pins-layout'));
    view?.update(pieces, dirty);
  }
  function readSummary(fresh = false, background = false) {
    if (reading && !fresh) return reading;
    clearTimeout(timer);
    timer = null;
    const pending = api.view('topic_pins', { topic_id: topicId },
      { signal, readClass: owner && !background ? undefined : 'background', whileBusy: current }).then(answer => {
      if (!current()) return;
      if (reading !== pending) return reading;
      const result = checkedView(answer, bootstrap.instance_id);
      if (result.topic_id !== topicId || !Array.isArray(result.pins)) throw Error('Couldn’t verify pinned pieces.');
      paint(result.pins);
      if (!timer) dirty.clear();
    }).catch(error => {
      // The first opening may be waiting on a rail request superseded
      // by a live refresh. Only the current request can fail that open.
      if (reading === pending) throw error;
      return reading;
    }).finally(() => { if (reading === pending) reading = null; });
    return reading = pending;
  }

  function hide() {
    if (!owner) return;
    owner.abort();
    owner = null;
    cancelPendingSearch();
    view?.hide();
    if (current()) layout();
    entry.removeAttribute('aria-busy');
    const resume = afterClose;
    afterClose = null;
    if (!signal.aborted) {
      focusTopic();
      resume?.();
    }
  }
  function close(then) {
    if (!owner || afterClose) return;
    afterClose = then ?? (() => {});
    if (history.state?.clewPins) history.back();
    else hide();
  }
  async function open(key, restore = false, from) {
    if (!current()) return;
    if (owner) {
      if (!key || afterClose) return;
      selected = key;
      if (history.state?.clewPins) {
        try { history.replaceState({ ...history.state, clewPins: { key } }, ''); }
        catch { /* The current page still honors the selection. */ }
      }
      view?.focus(key);
      return;
    }
    selected = key;
    opener = from ?? doc.activeElement;
    const visit = owner = new AbortController();
    layout();
    cancelPendingSearch();
    dismissMenus();
    if (!restore) {
      try { history.pushState({ ...history.state, clewPins: { key } }, ''); }
      catch { /* Feed and Escape still work without a history entry. */ }
    }
    entry.setAttribute('aria-busy', 'true');
    try {
      if (!view) {
        const module = await import('./pinned-pieces.mjs');
        await module.loadStyle(doc);
        if (owner !== visit) return;
        if (!current()) return close();
        view = module.mountPins({ ...actions, page, signal, session, current, entry, tabs, close,
          savePin, searchSignal: () => owner.signal });
      }
      view.show(summary);
      if (summary) {
        if (selected) view.focus(selected);
        // Never let a late refresh move focus or close the cached page.
        void readSummary(false, true).catch(() => {});
      } else {
        await readSummary();
        if (owner !== visit) return;
        if (!summary) throw Error('Couldn’t confirm pinned pieces.');
        if (selected) view.focus(selected);
      }
    } catch {
      if (owner === visit) close(() => { get('reader-status').textContent = 'Couldn’t open pinned pieces. Try again.'; });
    } finally {
      if (owner === visit) entry.removeAttribute('aria-busy');
    }
  }

  for (const button of [entry, large]) button.addEventListener('click', () => void open(undefined, false, button), { signal });
  list.addEventListener('click', event => {
    const row = event.target.closest('.pin-row');
    if (row) void open(row.dataset.pin, false, row);
  }, { signal });
  small.addEventListener('click', () => {
    list.hidden = !list.hidden;
    small.setAttribute('aria-expanded', String(!list.hidden));
    if (!list.hidden && !summary) void readSummary().catch(() => {});
    rail.dispatchEvent(new Event('pins-layout'));
  }, { signal });
  feed.addEventListener('click', () => { if (owner) close(); }, { signal });
  page.addEventListener('click', event => {
    if (!owner || event.defaultPrevented) return;
    const button = event.target.closest('#thread-heading button, button.open-team, button[data-knowledge]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    close(() => button.click());
  }, { capture: true, signal });
  doc.addEventListener('keydown', event => {
    if (!owner || event.defaultPrevented || event.isComposing || event.key !== 'Escape' ||
        doc.querySelector('dialog[open]') || event.target.closest('.fold-menu')) return;
    event.preventDefault();
    close();
  }, { signal });
  window.addEventListener('clew:pins', event => {
    if (!current() || event.detail !== topicId) return;
    const { pin, pinned, changed } = event.pinChange ?? {};
    if (pinned) lastRemoval = null;
    else if (changed) lastRemoval = pin;
    void readSummary(true).catch(() => {});
  }, { signal });
  desktop.addEventListener('change', layout, { signal });
  const cancel = afterPaint(window, () => {
    if (current()) void readSummary().catch(() => {});
  });
  signal.addEventListener('abort', () => {
    cancel();
    clearTimeout(timer);
    undo?.dismiss?.();
    hide();
    rail.hidden = entry.hidden = true;
    rail.style.minHeight = '';
    entry.textContent = 'Pinned';
    list.replaceChildren();
  }, { once: true });
  // Topic Notebook changes name the page. A linked wiki fact can
  // identify only its workspace, even on the private change cursor.
  function watches(item) {
    const { resource_kind: kind, resource_id: id } = item;
    if (!['memory', 'knowledge_page', 'linked_knowledge'].includes(kind)) return false;
    if (!summary && reading) {
      // The opening snapshot might predate this page change. Check its
      // identity once we know which pages the reader actually pinned.
      void reading.then(() => {
        if (summary && current() && watches(item)) refresh([kind]);
      }).catch(() => {});
      return false;
    }
    if (kind === 'memory') return notebookIds.has(id);
    if (kind === 'knowledge_page') return summary?.some(pin => pin.kind === 'wiki_page' && pin.id === id);
    if (kind === 'linked_knowledge' && id === actions.workspaceId) return summary?.some(pin => pin.kind === 'wiki_page');
    return false;
  }
  return { refresh, watches, updateTopic: () => view?.updateTopic(), authorityChanged() {
    reading = summary = lastRemoval = undefined;
    clearTimeout(timer);
    timer = null;
    dirty.clear();
    notebookIds.clear();
    undo?.dismiss?.();
    undo = null;
    layout();
    rail.dispatchEvent(new Event('pins-layout'));
    view?.update([]);
    void api.waitForPeople(signal).then(() => {
      if (current()) return readSummary();
    }).catch(() => {});
  }, restoreEntry() {
    if (history.state?.clewPins) void open(history.state.clewPins.key, true);
    else if (owner) hide();
    else return false;
    return true;
  } };
}
