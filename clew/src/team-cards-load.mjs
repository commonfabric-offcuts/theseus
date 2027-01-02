import { pieceFailed } from './recovery.mjs';
import { fullAppPath } from './full-app-links.mjs';
import { checkedView } from '../../web/freshness.mjs';

function fitHeldHeader(scroller, header) {
  const size = new ResizeObserver(() => { scroller.style.scrollPaddingTop = header.offsetHeight + 'px'; });
  size.observe(header);
  return () => {
    size.disconnect();
    scroller.style.removeProperty('scroll-padding-top');
  };
}

function holdTeamHeader(team, signal) {
  let header, release;
  // The released Team list builds its heading on open. Hold those same nodes
  // so List, Cards and the phone buttons keep their existing actions.
  const watch = new MutationObserver(() => {
    if (header && !team.contains(header)) {
      release();
      header = release = null;
    }
    const tabs = team.querySelector(':scope > .topic-tabs');
    if (!tabs || header) return;
    const parts = [...team.children].filter(node =>
      node.matches('.team-phone, .team-path, #team-topic-title, .topic-summary, .topic-tabs'));
    header = team.ownerDocument.createElement('header');
    header.className = 'clew-team-heading';
    parts[0].before(header);
    header.append(...parts);
    release = fitHeldHeader(team, header);
  });
  watch.observe(team, { childList: true });
  signal.addEventListener('abort', () => {
    watch.disconnect();
    release?.();
  }, { once: true });
}

// This controller never opens a read. The view and today's renderer are
// imported after an explicit Cards action, under the current topic visit.
export function mountTeamCards(page, signal, session, actions) {
  const doc = page.ownerDocument;
  const trigger = doc.getElementById('open-team-cards');
  const host = doc.getElementById('clew-team-cards');
  const heading = doc.getElementById('clew-team-cards-title');
  const back = doc.getElementById('clew-team-cards-back');
  const title = doc.getElementById('clew-team-cards-topic');
  const linkInTeam = 'a[href*="view=agents"]';
  const surface = host.querySelector('.clew-team-cards-body');
  const teamList = doc.getElementById('team-list');
  if (teamList) holdTeamHeader(teamList, signal);
  let active, view, returnFocus, undock;

  function hide(restore = true) {
    if (!active) return;
    actions.cancelPendingSearch();
    active.abort();
    active = view = null;
    trigger.setAttribute('aria-expanded', 'false');
    host.hidden = true;
    surface.replaceChildren();
    undock?.();
    undock = null;
    if (restore && !signal.aborted) returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
  }

  function close() {
    if (view?.canClose() === false) return false;
    hide();
    return true;
  }

  async function show(opener, team) {
    if (active || signal.aborted || session.api.peopleChecking || !page.dataset.topic) return;
    actions.cancelPendingSearch();
    actions.dismissMenus();
    active = new AbortController();
    returnFocus = opener;
    trigger.setAttribute('aria-expanded', 'true');
    const scope = active.signal;
    heading.textContent = 'Team cards';
    title.textContent = doc.getElementById('topic-title').textContent;
    const focus = team ? dockInTeam(team, opener, scope) : dockOverFeed();
    const status = doc.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = 'Opening cards…';
    surface.replaceChildren(status);
    host.hidden = false;
    host.scrollTop = 0;
    focus.focus({ preventScroll: true });
    try {
      const { openTeamCards } = await import('./team-cards.mjs');
      scope.throwIfAborted();
      const opened = await openTeamCards(surface, {
        ...session, ...actions, checkedView, fullAppPath, signal: scope, close, backFocus: () => focus,
        actionCurrent: () => !page.hidden && page.dataset.topic === actions.topicId,
        openMessage(topic, id, asReply) {
          if (close()) actions.openMessage(topic, id, asReply);
        },
      });
      if (!scope.aborted) view = opened;
    } catch {
      if (scope.aborted) return;
      pieceFailed('Team cards', scope);
      status.textContent = 'Couldn’t open Team cards.';
      const retry = doc.createElement('button');
      retry.type = 'button';
      retry.textContent = 'Retry';
      retry.onclick = () => { hide(false); void show(opener, team); };
      surface.replaceChildren(status, retry);
    }
  }

  function dockOverFeed() {
    host.dataset.overFeed = '';
    page.classList.add('clew-cards-open');
    const header = trigger.closest('header');
    const release = fitHeldHeader(host, host.querySelector('.clew-team-cards-heading'));
    const covered = [...page.children].filter(node => node !== host && node !== header && node.id !== 'for-you')
      .concat([...header.children].filter(node => node.id !== 'topic-panel'))
      .filter(node => !node.inert);
    for (const node of covered) node.inert = true;
    undock = () => {
      release();
      for (const node of covered) node.inert = false;
      delete host.dataset.overFeed;
      page.classList.remove('clew-cards-open');
    };
    return back;
  }

  function dockInTeam(team, opener, scope) {
    const bar = opener.closest('.team-bar');
    const list = opener.previousElementSibling;
    const chooseList = doc.createElement('button');
    chooseList.type = 'button';
    chooseList.textContent = list.textContent;
    chooseList.addEventListener('click', close, { signal: scope });
    list.replaceWith(chooseList);
    opener.setAttribute('aria-current', 'page');
    host.dataset.inTeam = '';
    const scroll = team.scrollTop;
    const wasInert = host.inert;
    host.inert = false;
    const covered = [...team.children].slice([...team.children].indexOf(bar) + 1);
    for (const node of covered) node.dataset.clewCardsCovered = '';
    bar.after(host);
    team.scrollTop = 0;
    const keep = new MutationObserver(() => {
      if (!team.contains(host) || team.hidden) hide(false);
    });
    keep.observe(team, { childList: true, attributes: true, attributeFilter: ['hidden'] });
    team.addEventListener('click', event => {
      if (event.target.closest('button[aria-controls="team-picker"], .open-feed, .team-phone button[aria-controls]') && !close()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, { signal: scope, capture: true });
    undock = () => {
      keep.disconnect();
      opener.removeAttribute('aria-current');
      chooseList.replaceWith(list);
      for (const node of covered) delete node.dataset.clewCardsCovered;
      delete host.dataset.inTeam;
      page.insertBefore(host, doc.getElementById('for-you'));
      if (!team.hidden) {
        host.inert = wasInert;
        team.scrollTop = scroll;
      }
    };
    return chooseList;
  }

  trigger.hidden = Boolean(doc.querySelector('#topic-views .open-team'));
  trigger.addEventListener('click', () => show(trigger), { signal });
  back.addEventListener('click', close, { signal });
  page.addEventListener('click', event => {
    const link = event.target.closest(linkInTeam);
    const team = link?.closest('#team-list');
    if (!team || event.defaultPrevented || event.button ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = new URL(link.href);
    if (target.origin !== doc.location.origin || target.searchParams.get('topic') !== actions.topicId) return;
    event.preventDefault();
    void show(link, team);
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (!active || event.defaultPrevented || event.isComposing || event.key !== 'Escape' ||
        doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, { signal, capture: true });
  signal.addEventListener('abort', () => { hide(false); trigger.hidden = true; }, { once: true });

  function keepTeamOnBack(visitURL) {
    const history = doc.defaultView.history;
    if (!host.hasAttribute('data-in-team') || doc.location.href !== visitURL ||
        history.state?.clewTeam || view?.canClose() !== false) return false;
    // Back reaches the same-address Feed entry. Return to the existing
    // Team entry, leaving the mounted Setup and its pending write in place.
    history.forward();
    return true;
  }

  return { canClose: () => view?.canClose() ?? true, keepTeamOnBack, update: () => view?.update() };
}
