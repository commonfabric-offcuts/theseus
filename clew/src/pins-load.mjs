import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { spokenNode } from '../../web/times.mjs';
import { loadMenus } from './menu-load.mjs';
import { pinKey } from './pin-targets.mjs';
export { pinKey } from './pin-targets.mjs';

export function pinTime(pin, doc) {
  const stamp = pin.edited_ms ?? (pin.kind === 'message' ? pin.sent_ms : null);
  if (!Number.isSafeInteger(stamp)) return null;
  const time = spokenNode(stamp, 'short', doc);
  time.title = (pin.edited_ms == null ? 'Sent ' : 'Edited ') + new Date(stamp).toLocaleString();
  return time;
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
  let summary, reading, owner, selected, view, afterClose, opener, undo, lastRemoval;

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
    if (!summary) return;
    const held = !summary.length && undo?.height;
    const hideRail = !desktop.matches || (!summary.length && !held);
    const hideTab = desktop.matches || (!summary.length && !owner);
    const focused = doc.activeElement;
    const paint = () => {
      rail.hidden = hideRail;
      entry.hidden = hideTab;
      rail.style.minHeight = held ? held + 'px' : '';
      entry.textContent = summary.length ? 'Pinned ' + summary.length : 'Pinned';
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

  function paint(pieces) {
    const removed = lastRemoval;
    lastRemoval = null;
    if (!pieces.length && removed) void offerUndo(removed);
    summary = pieces;
    list.replaceChildren(...pieces.map(pin => {
      const row = doc.createElement('button'), name = doc.createElement('span');
      row.type = 'button';
      row.className = 'pin-row';
      row.dataset.pin = pinKey(pin);
      name.textContent = pin.title || (pin.gone ? 'Link removed' : 'Pinned piece');
      row.append(name);
      const time = pinTime(pin, doc);
      if (time) row.append(time);
      return row;
    }));
    layout();
    rail.dispatchEvent(new Event('pins-layout'));
    view?.update(pieces);
  }
  function readSummary(fresh = false) {
    if (reading && !fresh) return reading;
    const pending = api.view('topic_pins', { topic_id: topicId },
      { signal, readClass: owner ? undefined : 'background', whileBusy: current }).then(answer => {
      if (!current() || reading !== pending) return;
      const result = checkedView(answer, bootstrap.instance_id);
      if (result.topic_id !== topicId || !Array.isArray(result.pins)) throw Error('Couldn’t verify pinned pieces.');
      paint(result.pins);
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
      view.show();
      // The rail may have been painted long before the reader opened Pinned.
      await readSummary();
      if (owner === visit && selected) view.focus(selected);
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
    if (current() && !summary) void readSummary().catch(() => {});
  });
  signal.addEventListener('abort', () => {
    cancel();
    undo?.dismiss?.();
    hide();
    rail.hidden = entry.hidden = true;
    rail.style.minHeight = '';
    entry.textContent = 'Pinned';
    list.replaceChildren();
  }, { once: true });
  return { updateTopic: () => view?.updateTopic(), restoreEntry() {
    if (history.state?.clewPins) void open(history.state.clewPins.key, true);
    else if (owner) hide();
    else return false;
    return true;
  } };
}
