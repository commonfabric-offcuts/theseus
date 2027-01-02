import { pieceFailed } from './recovery.mjs';
import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { spokenNode } from '../../web/times.mjs';

export const pinKey = pin => JSON.stringify([pin.kind, pin.id, pin.attachment_id]);

// Core receipts identify the operation but carry no ordering field.
// Stamp the first send, keeping retries of that operation in their place.
const attempts = new WeakMap();
let lastAttempt = 0;
export function pinAttempt(request) {
  if (!attempts.has(request)) attempts.set(request, ++lastAttempt);
  return attempts.get(request);
}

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
  let refusedThrough = 0;
  const confirmedAt = new Map();

  // Both the pin rail above the threads and the marks inside them can
  // move a pressed row. Let the click land before applying a late read.
  let press, release, releaseTimer;
  function endPress() {
    clearTimeout(releaseTimer);
    release?.();
    press = release = null;
  }
  page.addEventListener('pointerdown', event => {
    if (!event.isPrimary) return;
    clearTimeout(releaseTimer);
    if (!event.target.closest('#current-thread, a[data-thread-id]')) return endPress();
    press ??= new Promise(resolve => { release = resolve; });
  }, { signal, capture: true });
  for (const type of ['pointerup', 'pointercancel']) doc.addEventListener(type, event => {
    if (press && event.isPrimary) releaseTimer = setTimeout(endPress, 0);
  }, { signal, capture: true });
  window.addEventListener('blur', endPress, { signal });
  signal.addEventListener('abort', endPress, { once: true });

  const markThreads = pieces => rail.dispatchEvent(new CustomEvent('thread-pins', { detail: pieces }));
  const dirty = new Set(), notebookIds = new Set();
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
    const countChanged = summary?.length !== pieces.length;
    if (countChanged) entry.textContent = pieces.length ? 'Pinned ' + pieces.length : 'Pinned';
    const previous = new Map(summary?.map(pin => [pinKey(pin), pin]));
    let layout = countChanged;
    syncPins(list, pieces, (pin, host) => {
      let row = host?.firstElementChild;
      if (!row) {
        host = doc.createElement('div');
        row = doc.createElement('button');
        host.append(row);
        row.type = 'button';
        row.className = 'pin-row';
        row.dataset.pin = pinKey(pin);
        row.append(doc.createElement('span'));
      }
      const old = previous.get(pinKey(pin));
      if (!old || old.title !== pin.title || old.gone !== pin.gone ||
          old.sent_ms !== pin.sent_ms || old.edited_ms !== pin.edited_ms) {
        pinHeading(row, row.firstElementChild, pin);
        layout = true;
      }
      session.statusLine.pin(host, pin);
      return host;
    });
    // A deleted page is absent from the summary but can be restored
    // under its saved identity. Remember only IDs, for this visit.
    for (const pin of pieces) if (pin.kind === 'page') notebookIds.add(pin.id);
    summary = pieces;
    markThreads(pieces);
    if (layout) rail.dispatchEvent(new Event('pins-layout'));
    view?.update(pieces, dirty);
  }
  // A refusal must clear every pin immediately, even during a press.
  // Keep only the space the rail and marked links occupied until release.
  function reserveSpace() {
    if (!press || !summary?.length) return;
    const rows = [rail, list];
    for (const mark of page.querySelectorAll('.thread-pin')) {
      rows.push(mark.closest('#current-thread, a[data-thread-id]'));
    }
    // The rail has already shrunk. A rounded CSS height followed by a
    // second flex pass can move the pressed thread before its click.
    const shrink = rail.style.flexShrink;
    const sizes = rows.map(row => [row, row.style.height,
      row === rail ? rail.getBoundingClientRect().height + 'px' : getComputedStyle(row).height]);
    rail.style.flexShrink = '0';
    for (const [row, , height] of sizes) row.style.height = height;
    void press.then(() => {
      for (const [row, original] of sizes) row.style.height = original;
      rail.style.flexShrink = shrink;
    });
  }

  function readSummary(fresh = false, background = false) {
    if (reading && !fresh) return reading;
    clearTimeout(timer);
    timer = null;
    const pending = api.view('topic_pins', { topic_id: topicId },
      { signal, readClass: owner && !background ? undefined : 'background', whileBusy: current }).then(async answer => {
      if (press) await press;
      if (!current()) return;
      if (reading !== pending) return reading;
      const result = checkedView(answer, bootstrap.instance_id);
      if (result.topic_id !== topicId || !Array.isArray(result.pins)) throw Error('Couldn’t verify pinned pieces.');
      paint(result.pins);
      if (!timer) dirty.clear();
    }).catch(error => {
      // The first opening may be waiting on a rail request superseded
      // by a live refresh. Only the current request can fail that open.
      if (reading === pending) {
        // A refused read retires every saved row and body. A transient
        // failure cannot undo a confirmed change or move existing rows.
        if (current() && (error.status === 403 || error.details?.error?.code === 'FORBIDDEN')) {
          refusedThrough = lastAttempt;
          confirmedAt.clear();
          notebookIds.clear();
          reserveSpace();
          paint([]);
        }
        throw error;
      }
      return reading;
    }).finally(() => { if (reading === pending) reading = null; });
    return reading = pending;
  }

  // Both command paths call this only after verifying the receipt.
  // Use the visible piece until the next summary supplies full metadata.
  function confirmed(pin, pinned, order) {
    const key = pinKey(pin);
    if (!current() || !(order > (confirmedAt.get(key) ?? refusedThrough))) return;
    confirmedAt.set(key, order);
    function apply() {
      if (!current() || confirmedAt.get(key) !== order) return;
      const pieces = summary ?? [];
      const index = pieces.findIndex(piece => pinKey(piece) === key);
      if (pinned && index < 0) paint([...pieces, pin]);
      if (!pinned && index >= 0) paint(pieces.filter((_, i) => i !== index));
    }
    if (press) void press.then(apply);
    else apply();
    void readSummary(true).catch(() => {});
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
          confirmed, searchSignal: () => owner.signal });
      }
      view.show(summary, { focusTitle });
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
    if (event.detail !== topicId) return;
    const change = event.pinChange;
    if (change) confirmed(change.pin, change.pinned, change.order);
    else void readSummary(true).catch(() => {});
  }, { signal });
  const cancel = afterPaint(window, () => {
    if (current() && !summary) void readSummary().catch(() => {});
  });
  signal.addEventListener('abort', () => {
    cancel();
    clearTimeout(timer);
    hide();
    rail.hidden = entry.hidden = true;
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
  return { open, refresh, watches, updateTopic: () => view?.updateTopic(), restoreEntry() {
    if (history.state?.clewPins) void open(history.state.clewPins.key, { restore: true });
    else if (owner) hide();
    else return false;
    return true;
  } };
}
