import { pieceFailed } from './recovery.mjs';
// Team has one history entry within the visit. Keep the reader and its
// writing mounted, but stop the covered messages from earning read marks.
export function teamPage(page, signal, session, actions) {
  const doc = page.ownerDocument, win = doc.defaultView, history = win.history;
  const host = doc.getElementById('team-list');
  const tabs = doc.querySelector('#topic-views .topic-tabs');
  const button = tabs.querySelector('.open-team');
  const topic = actions.topicId;
  tabs.querySelector('[data-more]').href = '/?' + new URLSearchParams({ topic });
  let pending, view, restore, afterClose, behind;
  function hide() {
    pending?.abort();
    pending = view = null;
    host.hidden = true;
    // Move the same controls back, including any actions added at the join.
    if (host.contains(tabs)) {
      const holder = doc.getElementById('topic-views');
      holder.append(tabs);
      holder.style.removeProperty('height');
      const feed = tabs.querySelector('.open-feed');
      feed.setAttribute('aria-current', 'page');
      feed.disabled = true;
      button.disabled = false;
      button.removeAttribute('aria-current');
    }
    host.replaceChildren();
    doc.documentElement.classList.remove('show-team');
    for (const node of behind ?? []) node.inert = false;
    behind = null;
    button.setAttribute('aria-expanded', 'false');
    if (!signal.aborted) {
      restore?.focus({ preventScroll: true });
      afterClose?.();
    }
    restore = afterClose = null;
  }
  function close(then) {
    if (!pending || afterClose) return;
    afterClose = then ?? (() => {});
    if (history.state?.clewTeam) history.back();
    else hide();
  }
  async function show(opener) {
    if (pending || signal.aborted || session.api.peopleChecking || !page.dataset.topic) return;
    const owner = pending = new AbortController();
    restore = opener;
    actions.cancelPendingSearch();
    actions.dismissMenus();
    doc.documentElement.classList.add('show-team');
    if (opener) {
      try { history.pushState({ ...history.state, clewTeam: true }, ''); }
      catch { /* Feed and Escape still work without a history entry. */ }
    }
    button.setAttribute('aria-expanded', 'true');
    behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== host &&
      node.id !== 'for-you' && !node.inert);
    for (const node of behind) node.inert = true;
    try {
      const module = await import('./team.mjs');
      owner.signal.throwIfAborted();
      const opened = await module.openTeam(host, { ...session, ...actions, signal: owner.signal, tabs, close });
      if (owner.signal.aborted) return;
      view = opened;
      if (!opener && actions.restoreCards) {
        actions.restoreCards = false;
        host.querySelector('a[href*="view=agents"]')?.click();
      }
    } catch {
      if (owner.signal.aborted) return;
      close(() => { pieceFailed('Team', signal); });
    }
  }
  button.addEventListener('click', () => show(button), { signal });
  doc.addEventListener('keydown', event => {
    if (!pending || event.defaultPrevented || event.isComposing || event.key !== 'Escape' ||
        doc.querySelector('dialog[open]') || event.target.closest('.fold-menu')) return;
    event.preventDefault();
    close();
  }, { signal });
  // A column action must retire this history entry before creating another.
  page.addEventListener('click', event => {
    // Settings may already have claimed this click to close its own entry.
    if (!pending || event.defaultPrevented) return;
    const button = event.target.closest('[data-pins=large], .pin-row, #thread-heading button');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    close(() => button.click());
  }, { capture: true, signal });
  signal.addEventListener('abort', hide, { once: true });
  function restoreEntry() {
    if (history.state?.clewTeam) void show();
    else if (pending) hide();
    else return false;
    return true;
  }
  return { restoreEntry, update: () => view?.update() };
}
