// Knowledge has one history entry within the visit. Keep the reader and its
// writing mounted, but stop the covered messages from earning read marks.
export function knowledgePage(page, signal, session, actions) {
  const doc = page.ownerDocument, win = doc.defaultView, history = win.history;
  const host = doc.getElementById('knowledge');
  const tabs = doc.querySelector('#topic-views .topic-tabs');
  const button = tabs.querySelector('[data-knowledge]');
  const topic = actions.topicId;
  const team = tabs.querySelector('.open-team');
  if (team.matches('a')) team.href = '/?' + new URLSearchParams({ topic, view: 'agents' });
  tabs.querySelector('[data-more]').href = '/?' + new URLSearchParams({ topic });
  let pending, view, restore, afterClose, behind, currentTopic;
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
    doc.documentElement.classList.remove('show-knowledge');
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
    if (history.state?.clewKnowledge) history.back();
    else hide();
  }
  async function show(opener) {
    if (pending || signal.aborted || session.api.peopleChecking || page.hidden || page.dataset.topic !== topic) return;
    const owner = pending = new AbortController();
    restore = opener;
    actions.dismissMenus();
    doc.documentElement.classList.add('show-knowledge');
    if (opener) {
      try { history.pushState({ ...history.state, clewKnowledge: true }, ''); }
      catch { /* Feed and Escape still work without a history entry. */ }
    }
    button.setAttribute('aria-expanded', 'true');
    behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== host &&
      node.id !== 'for-you' && !node.inert);
    for (const node of behind) node.inert = true;
    try {
      const module = await import('./knowledge.mjs');
      owner.signal.throwIfAborted();
      const opened = await module.openKnowledge(host, { ...session, ...actions, signal: owner.signal, tabs, close, topic: () => currentTopic });
      if (!owner.signal.aborted) view = opened;
    } catch {
      if (owner.signal.aborted) return;
      close(() => { doc.getElementById('reader-status').textContent = 'Couldn’t open Knowledge. Try again.'; });
    }
  }
  button.addEventListener('click', () => {
    // At integration Team owns its history entry and the very same tabs.
    const list = button.closest('#team-list');
    if (!list) return void show(button);
    const left = new MutationObserver(() => {
      if (!list.hidden) return;
      left.disconnect();
      void show(button);
    });
    left.observe(list, { attributes: true, attributeFilter: ['hidden'] });
    signal.addEventListener('abort', () => left.disconnect(), { once: true });
    tabs.querySelector('.open-feed').click();
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (!pending || event.defaultPrevented || event.isComposing || event.key !== 'Escape' ||
        doc.querySelector('dialog[open]') || event.target.closest('.fold-menu')) return;
    event.preventDefault();
    if (!view?.back()) close();
  }, { signal });
  // A column action must retire this history entry before creating another.
  page.addEventListener('click', event => {
    if (!pending) return;
    const button = event.target.closest('#thread-heading button, button.open-team, #open-pins');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    close(() => button.click());
  }, { capture: true, signal });
  signal.addEventListener('abort', hide, { once: true });
  function restoreEntry() {
    if (history.state?.clewKnowledge) void show();
    else if (pending) hide();
    else return false;
    return true;
  }
  return {
    restoreEntry,
    resume() { view?.resume(); },
    topic(value) { currentTopic = value; view?.update(); },
  };
}
