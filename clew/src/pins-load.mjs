import { pieceFailed } from './recovery.mjs';
import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { spokenNode } from '../../web/times.mjs';

export const pinKey = pin => JSON.stringify([pin.kind, pin.id, pin.attachment_id]);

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
  const { topicId, dismissMenus, cancelPendingSearch } = actions;
  const { api, bootstrap } = session, doc = page.ownerDocument;
  const get = id => doc.getElementById(id);
  const rail = get('pins-rail'), list = get('pins-list'), entry = get('open-pins');
  const small = rail.querySelector('[data-pins=small]'), large = rail.querySelector('[data-pins=large]');
  const tabs = page.querySelector('#topic-views .topic-tabs'), feed = tabs.querySelector('.open-feed');
  rail.hidden = entry.hidden = list.hidden = false;
  small.setAttribute('aria-expanded', 'true');
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden && page.dataset.topic === topicId;
  let summary, reading, owner, selected, view, afterClose;

  function paint(pieces) {
    summary = pieces;
    entry.textContent = pieces.length ? 'Pinned ' + pieces.length : 'Pinned';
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
    entry.removeAttribute('aria-busy');
    const resume = afterClose;
    afterClose = null;
    if (!signal.aborted) {
      entry.focus({ preventScroll: true });
      resume?.();
    }
  }
  function close(then) {
    if (!owner || afterClose) return;
    afterClose = then ?? (() => {});
    if (history.state?.clewPins) history.back();
    else hide();
  }
  async function open(key, { restore = false, focusTitle = false } = {}) {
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
    const visit = owner = new AbortController();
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
          load: () => readSummary(true), searchSignal: () => owner.signal });
      }
      view.show({ focusTitle });
      // The rail may have been painted long before the reader opened Pinned.
      await readSummary();
      if (owner === visit && selected) view.focus(selected);
    } catch {
      if (owner === visit) {
        const key = selected;
        close(() => pieceFailed('Pinned', signal, { key }));
      }
    } finally {
      if (owner === visit) entry.removeAttribute('aria-busy');
    }
  }

  for (const button of [entry, large]) button.addEventListener('click', () => void open(), { signal });
  list.addEventListener('click', event => {
    const row = event.target.closest('.pin-row');
    if (row) void open(row.dataset.pin);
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
    if (event.detail === topicId) void readSummary(true).catch(() => {});
  }, { signal });
  const cancel = afterPaint(window, () => {
    if (current() && !summary) void readSummary().catch(() => {});
  });
  signal.addEventListener('abort', () => {
    cancel();
    hide();
    rail.hidden = entry.hidden = true;
    entry.textContent = 'Pinned';
    list.replaceChildren();
  }, { once: true });
  return { open, updateTopic: () => view?.updateTopic(), restoreEntry() {
    if (history.state?.clewPins) void open(history.state.clewPins.key, { restore: true });
    else if (owner) hide();
    else return false;
    return true;
  } };
}
