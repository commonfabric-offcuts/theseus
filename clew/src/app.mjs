import { afterPaint } from '../../web/after-paint.mjs';
import { mountOutline } from './outline.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { readingOptions } from './reading-options.mjs';
import { settingsPage } from './settings-load.mjs';
import { connect } from './session.mjs';
import { reader, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { publicTarget } from './threads.mjs';
import { readingPlace } from './reading-place.mjs';
import { threadHistory } from './history.mjs';
import { loadMenus, mountMenus } from './menu-load.mjs';
import { mountFolds } from './folds.mjs';
import { shownTime } from '../../web/times.mjs';
import { knowledgePage } from './knowledge-load.mjs';
import { teamPage } from './team-load.mjs';
import { mountKeys } from './keys.mjs';
import { mountCards } from './cards.mjs';
import { mountReply, replyTarget } from './reply.mjs';
import { pendingReturn } from './window-return.mjs';
import { mountWriting, writingJournal, closeWriting } from './new-thread.mjs';
import { mountTeamCards } from './team-cards-load.mjs';
import { refreshesContent } from '../../web/live.mjs';
import { commandLetter, onMac, typingField } from '../../web/writing-input.mjs';
import { inlineWords, parseBlocks } from '../../web/message-format.mjs';

function shownWords(blocks) {
  return blocks.map(block => {
    if (block.kind === 'quote' && block.blocks) return shownWords(block.blocks);
    if (block.kind === 'list') return block.items.map(item => inlineWords(item.words)).join(' ');
    if (block.kind === 'table') {
      return [block.head, ...block.rows].flatMap(row => row.cells.map(inlineWords)).join(' ');
    }
    return block.kind === 'code' ? block.words.text : inlineWords(block.words);
  }).join(' ');
}

const get = id => document.getElementById(id);
const page = get('clew'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const denied = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
let knowledge, team, teamCards, visit, session, settings, outline, reload, keepReply, dismissMenus, visitURL, navigation = 0;

let forYouWriterRetired = Promise.resolve();
let forYou, forYouWorkspace, forYouMessages, topicWriter, countsStarted = false, countsSequence = -1, addressed, countRead;
const forYouButton = get('for-you'), retry = get('retry');

function forYouArrivals(counts, sequence) {
  if (life.signal.aborted || !Number.isSafeInteger(sequence) || sequence < countsSequence ||
      !Number.isSafeInteger(counts?.addressed)) return;
  countsSequence = sequence;
  const arrivalsChanged = addressed !== undefined && addressed !== counts.addressed;
  addressed = counts.addressed;
  return arrivalsChanged;
}

function showWaitingCount(count) {
  if (!Number.isSafeInteger(count) || count < 0) return;
  countRead?.abort();
  forYouButton.toggleAttribute('data-waiting', count > 0);
  get('for-you-waiting').textContent = count > 0 ? ' ' + count : '';
}

function readWaitingCount() {
  if (!countsStarted || session.api.peopleChecking) return;
  countRead?.abort();
  const request = countRead = new AbortController();
  const signal = AbortSignal.any([life.signal, request.signal]);
  void session.api.view('for_you', {}, { signal, readClass: 'background', whileBusy: () => !signal.aborted })
    .then(value => {
      if (!signal.aborted) showWaitingCount(checkedView(value, session.bootstrap.instance_id).count);
    }).catch(() => {});
}

function offerForYou(workspace, signal) {
  if (session.windowView) return;
  forYouWorkspace = workspace;
  const cancel = afterPaint(window, () => {
    if (signal.aborted || !['human', undefined].includes(session.bootstrap.actor_kind)) return;
    forYouButton.hidden = false;
    if (countsStarted) return;
    countsStarted = true;
    readWaitingCount();
  });
  signal.addEventListener('abort', cancel, { once: true });
}

async function openForYou() {
  if (forYouButton.getAttribute('aria-busy') === 'true' || forYouButton.hidden ||
      session.api.peopleChecking || !visit) return;
  const { signal } = visit;
  forYouButton.setAttribute('aria-busy', 'true');
  try {
    const module = await import('./for-you.mjs');
    signal.throwIfAborted();
    forYou = await module.openForYou({
      parent: page, opener: forYouButton, session, workspace: forYouWorkspace, visit: signal,
      navigate: href => navigate(new URL(href, location.href).href), replyTo: writeForYouReply,
      usable: () => !session.api.peopleChecking && !page.hidden,
      updateWaitCount: showWaitingCount, loaded: id => forYouMessages?.get(id),
    });
  } catch {
    if (!signal.aborted) status.textContent = 'Couldn’t open For you. Try again.';
  } finally {
    forYouButton.removeAttribute('aria-busy');
  }
}

async function writeForYouReply(host, item, signal, published, close, beforeSubmit) {
  const target = { ...item, id: item.source_ref.id, author_id: item.author };
  const selection = { id: target.id, remember() {} };
  // A new dialog may open while the old writer is still releasing the
  // journal. Keep that handoff with the visit, outside either dialog.
  const previous = forYouWriterRetired;
  const retired = Promise.withResolvers();
  forYouWriterRetired = retired.promise;

  await previous;
  let lease;
  async function release() {
    try {
      if (lease) {
        await Promise.allSettled(lease.journal.queues.values());
        await lease.release();
      }
    } finally {
      retired.resolve();
    }
  }
  try {
    signal.throwIfAborted();
    const root = item.stack_position?.root_id ?? item.dossier?.root_id ?? target.id;
    if (item.topic_id === page.dataset.topic && topicWriter) {
      lease = await topicWriter.borrow(target.id, root);
    }
    if (!lease) {
      const journal = await writingJournal(session, item.topic_id, root, target, signal);
      signal.throwIfAborted();
      lease = { journal, release: () => journal.close() };
    }
    signal.throwIfAborted();
    const keep = await mountReply(host, { ...session, topicId: item.topic_id, signal, selection,
      messages: () => new Map([[target.id, target]]), journal: lease.journal, refresh,
      confirmed: published, close, beforeSubmit, commit: item.commit_seq });
    signal.throwIfAborted();
    signal.addEventListener('abort', release, { once: true });
    keep.field.focus();
    return keep;
  } catch (error) {
    await release();
    throw error;
  }
}

const searchButton = get('clew-search');
const searchRequests = new WeakMap();
let search, rememberPlace;

function closeSearch() {
  search?.close(false);
}

function cancelPendingSearch() {
  if (search && !search.focus) search.close();
}

function searchOrigin(opener) {
  return { opener, selection: [opener.selectionStart, opener.selectionEnd, opener.selectionDirection],
    scroll: { top: window.scrollY, left: window.scrollX, behavior: 'instant' } };
}

function requestSearch(origin, button, { dialog, signal }) {
  const available = () => !signal.aborted && !life.signal.aborted && !page.hidden && !searchButton.hidden &&
    button.isConnected && origin.opener.isConnected && !origin.opener.closest('[inert]') &&
    (!dialog || dialog.open) && [...document.querySelectorAll('dialog[open]')].every(open => open === dialog);
  if (search?.focus || !available()) return;
  cancelPendingSearch();
  dismissMenus?.();
  const pending = { close: cancel, enter: false };
  let opened;
  function detach() {
    signal.removeEventListener('abort', cancel);
    button.removeAttribute('aria-busy');
  }
  function cancel() {
    if (search === pending) {
      search = null;
      detach();
    } else if (opened && search === opened) {
      opened.close(false);
    }
  }
  signal.addEventListener('abort', cancel, { once: true });
  button.setAttribute('aria-busy', 'true');
  search = pending;
  import('./search.mjs').then(async module => {
    if (search !== pending) return;
    await module.loadSearchStyle(document);
    if (search !== pending) return;
    if (!available()) return cancel();
    opened = module.openSearch({
      page, ...origin, session, enter: pending.enter, inlineWords, refreshesContent,
      readWords: source => shownWords(parseBlocks(source)),
      workspace: forYouWorkspace ?? outline.workspace,
      currentTopic: topic => topic === page.dataset.topic || [...get('outline').children].some(link => link.dataset.topicId === topic),
      open({ topic, message }) {
        rememberPlace?.();
        const href = '/clew/?' + new URLSearchParams({ topic, ...(message && { message }) });
        void navigate(new URL(href, location.href).href, { searchTarget: message });
      },
      closed() {
        search = null;
        detach();
      },
    });
    search = opened;
    button.removeAttribute('aria-busy');
  }).catch(() => {
    if (search !== pending) return;
    cancel();
    status.textContent = "Some results couldn't load";
    if (available()) button.focus({ preventScroll: true });
  });
}

function bindSearchButton(button, signal, { dialog, searchSignal = () => signal } = {}) {
  const open = origin => requestSearch(origin, button, { dialog, signal: searchSignal() });
  searchRequests.set(button, open);
  let previous;
  button.addEventListener('pointerdown', event => {
    const focused = document.activeElement;
    previous = typingField(focused) ? searchOrigin(focused) : null;
    if (event.pointerType === 'mouse' && previous) event.preventDefault();
  }, { signal });
  button.addEventListener('pointercancel', () => { previous = null; }, { signal });
  button.addEventListener('click', event => {
    const origin = event.detail && previous?.opener.isConnected ? previous : searchOrigin(button);
    previous = null;
    open(origin);
  }, { signal });
}

function mountPhoneNav(host, close, signal, searchOwner) {
  const nav = document.createElement('nav');
  nav.className = 'clew-phone-nav';
  nav.setAttribute('aria-label', 'Topic navigation');
  const topics = get('phone-nav').querySelector('[aria-controls="topic-panel"]');
  const threads = get('phone-nav').querySelector('[aria-controls="all-threads"]');
  for (const control of [topics, searchButton, threads]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = control.firstChild.textContent;
    if (control === searchButton) {
      button.setAttribute('aria-haspopup', 'dialog');
      bindSearchButton(button, signal, searchOwner);
    } else {
      button.setAttribute('aria-controls', control.getAttribute('aria-controls'));
      button.addEventListener('click', () => close(() => control.click()), { signal });
    }
    nav.append(button);
  }
  host.append(nav);
  return nav;
}

const pinLayouts = new Map();

function offerPins(signal, { topicId, workspaceId, place, hasWriter }) {
  const rail = get('pins-rail'), entry = get('open-pins');
  page.querySelector('.topic-tabs [data-more]')?.after(entry);
  const { api, bootstrap } = session;
  const layoutKey = JSON.stringify([bootstrap.instance_id, bootstrap.actor, topicId]);
  const saved = pinLayouts.get(layoutKey);
  const desktop = window.matchMedia('(min-width: 1200px)');
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden && page.dataset.topic === topicId;
  const buttons = [...rail.querySelectorAll('[data-pins]'), entry];
  const busy = value => buttons.forEach(button => button.toggleAttribute('aria-busy', value));
  let pins, opening, summary, undo, lastRemoval, version = 0;

  async function savePin(pin, pinned) {
    const menus = await loadMenus();
    return menus.writePin(session, signal, current, topicId, pin, pinned);
  }

  function focusElsewhere() {
    const candidates = [get('thread-title'), get('new-thread'), page.querySelector('.open-feed')];
    const target = candidates.find(el => el && !el.disabled && el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible' && !el.closest('[hidden], [inert]'));
    if (target) target.focus({ preventScroll: true });
    else {
      const tabs = page.querySelector('.topic-tabs');
      tabs.tabIndex = -1;
      tabs.focus({ preventScroll: true });
    }
  }

  function presentSummary() {
    if (!current() || !summary) return;
    const held = !summary.length && undo?.hold;
    const hideRail = !desktop.matches || !summary.length && !held;
    const hideEntry = desktop.matches || !summary.length;
    const focus = document.activeElement;
    const restoreFocus = (hideRail && rail.contains(focus)) || (hideEntry && entry === focus);
    const paint = () => {
      rail.hidden = hideRail;
      entry.hidden = hideEntry;
      entry.textContent = 'Pinned' + (summary.length ? ' ' + summary.length : '');
      if (held) rail.style.minHeight = undo.height ? undo.height + 'px' : '';
      else if (!summary.length) rail.style.minHeight = '';
      else if (!pins && saved?.height) rail.style.minHeight = saved.height + 'px';
      else if (pins && undo?.height) rail.style.minHeight = '';
    };
    if (entry.hidden !== hideEntry) place.paint(paint);
    else paint();
    if (restoreFocus) focusElsewhere();
    if (!pins && !hideRail && summary.length) void open();
  }

  async function readSummary() {
    const stamp = ++version;
    const result = checkedView(await api.view('topic_pins', { topic_id: topicId },
      { signal, readClass: 'background', whileBusy: current }), bootstrap.instance_id);
    if (!current() || stamp !== version) return;
    if (result.topic_id !== topicId || !Array.isArray(result.pins)) throw Error('Couldn’t verify pinned pieces.');
    const removed = lastRemoval;
    lastRemoval = null;
    if (!result.pins.length && removed) void offerUndo(removed);
    summary = result.pins;
    presentSummary();
    pins?.update(summary);
    return summary;
  }

  async function offerUndo(pin) {
    const prior = undo;
    const ticket = undo = { hold: Boolean(summary?.length),
      height: rail.hidden ? 0 : rail.getBoundingClientRect().height };
    prior?.dismiss?.();
    const finish = () => {
      if (undo !== ticket) return;
      undo = null;
      if (!rail.hidden && summary?.length) rail.style.minHeight = '';
      presentSummary();
    };
    try {
      const { showPinUndo } = await loadMenus();
      if (!current() || undo !== ticket) return;
      ticket.dismiss = showPinUndo(document, async () => {
        if (!current() || undo !== ticket) return;
        try {
          const result = await savePin(pin, true);
          if (result && current()) ticket.dismiss();
        } catch (error) {
          if (current()) status.textContent = error.message || 'Couldn’t restore the pin.';
        }
      }, finish);
    } catch { finish(); }
  }

  desktop.addEventListener('change', presentSummary, { signal });
  signal.addEventListener('abort', () => {
    const notice = undo;
    undo = null;
    notice?.dismiss?.();
    rail.hidden = entry.hidden = true;
    rail.style.minHeight = '';
    entry.textContent = 'Pinned';
    busy(false);
  }, { once: true });
  async function open(button) {
    if (opening || !current()) return;
    if (button?.dataset.pins === 'large') cancelPendingSearch();
    try {
      if (!pins) {
        busy(true);
        opening = import('./pinned-pieces.mjs');
        const module = await opening;
        signal.throwIfAborted();
        pins = module.mountPins({ page, rail, entry, signal, session, topicId, workspaceId, place, current,
          initialPins: summary, compactOpen: saved?.compact ?? false, mountPhoneNav, cancelPendingSearch,
          readSummary, focusElsewhere, savePin,
          ready() { if (current() && !undo) rail.style.minHeight = ''; },
          remember(height, compact) { if (summary?.length) pinLayouts.set(layoutKey, { height, compact }); },
          navigate: (topic, message) => {
            const destination = new URL('/clew/', location.href);
            destination.searchParams.set('topic', topic);
            if (message) destination.searchParams.set('message', message);
            return navigate(destination.href);
          } });
      }
      if (button) await pins.toggle(button);
    } catch {
      if (!signal.aborted) status.textContent = 'Couldn’t open pinned pieces. Try again.';
    } finally {
      opening = null;
      if (!signal.aborted) busy(false);
    }
  }
  for (const button of buttons) button.addEventListener('click', () => {
    const team = button.closest('#team-list');
    if (!team) { void open(button); return; }
    // Team moves the shared tab row and owns a history entry. Leave it
    // through its Feed action before opening the pinned gallery.
    const closed = new MutationObserver(() => {
      if (!team.hidden) return;
      closed.disconnect();
      void open(button);
    });
    closed.observe(team, { attributes: true, attributeFilter: ['hidden'] });
    signal.addEventListener('abort', () => closed.disconnect(), { once: true });
    team.querySelector('.open-feed').click();
  }, { signal });
  window.addEventListener('clew:pins', event => {
    if (!current() || event.detail !== topicId) return;
    const { pin, pinned, changed } = event.pinChange ?? {};
    if (pinned) lastRemoval = null;
    else if (changed) lastRemoval = pin;
    void readSummary().catch(() => {});
  }, { signal });
  const writerSettled = () => !hasWriter || ['ready', 'read-only', 'unavailable'].includes(reply.dataset.journal);
  const ready = new MutationObserver(loadAfterPaint);
  function loadAfterPaint() {
    if (!writerSettled()) return;
    ready.disconnect();
    const cancel = afterPaint(window, () => {
      if (current() && !version) void readSummary().catch(() => {});
    });
    signal.addEventListener('abort', cancel, { once: true });
  }
  ready.observe(reply, { attributeFilter: ['data-journal'] });
  loadAfterPaint();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && current() && summary === undefined && writerSettled()) {
      void readSummary().catch(() => {});
    }
  }, { signal });
  signal.addEventListener('abort', () => ready.disconnect(), { once: true });
}

function leave() {
  closeSearch();
  rememberPlace = null;
  if (visit) leaveFormattedText();
  visit?.abort();
  knowledge = team = teamCards = keepReply = forYou = topicWriter = null;
  forYouWorkspace = forYouMessages = null;
  forYouButton.hidden = true;
  dismissMenus = settings = null;
  reload = null;
  visit = null;
  delete window[inspection];
  delete page.dataset.topic;
  delete page.dataset.away;
  get('show-window').hidden = true;
  delete page.dataset.summary;
  delete reply.dataset.journal;
  messages.replaceChildren();
  notice.clear();
  reply.replaceChildren();
  get('current-thread').textContent = '';
  title.textContent = document.title = 'Clew';
}

function unavailable() {
  leave();
  outline?.clear();
  page.hidden = true;
  searchButton.hidden = true;
  get('load-error').hidden = false;
}

function expired() {
  if (life.signal.aborted) return;
  life.abort();
  unavailable();
}

history.scrollRestoration = 'manual';
async function open(timing, write, replyTo, searchTarget, transfer, closed) {
  if (life.signal.aborted) return;
  leave();
  const { api, bootstrap } = session;
  visit = new AbortController();
  visitURL = location.href;
  const { signal } = visit;
  api.openingTiming = timing;
  searchButton.hidden = Boolean(session.windowView);
  if (!get('load-error').hidden) {
    get('load-error').hidden = true;
    page.hidden = Boolean(api.peopleChecking);
  }
  const query = new URLSearchParams(location.search);
  const topicId = query.get('topic'), messageId = query.get('message');
  const topicOnly = !!topicId && !messageId && history.state?.clewTopic === topicId;
  messages.setAttribute('aria-busy', 'true');
  status.textContent = '';
  const summary = !topicId && query.get('outcome');
  if (summary) page.dataset.summary = summary;
  outline.select(topicId, summary);
  window.scrollTo(0, 0);
  const failed = error => {
    if (signal.aborted) return;
    // A denied destination ends the visit, not the authenticated session.
    // Clear it synchronously. Only this opening can report until Back or
    // another navigation replaces it. Losing access after paint still expires.
    if (!page.dataset.topic && readFailure(error).kind === 'forbidden' && error?.status !== 401) {
      unavailable();
      timing?.report(session, life.signal, null, error);
      return;
    }
    if (denied(error)) return expired();
    // A missed background read during renewal must not insert a retry
    // row above the current reading place. The live feed and poll retry it.
    if (page.dataset.topic && api.peopleChecking && readFailure(error).unreached) return;
    timing?.report(session, signal, null, error);
    messages.removeAttribute('aria-busy');
    notice.failed();
  };
  const threadRows = new WeakMap();
  const menus = mountMenus(page, signal, session, { threadRows,
    reply: id => navigate(new URL('/clew/?' + new URLSearchParams({ topic: topicId, message: id }),
      location.href).href + (session.windowView ? location.hash : ''), { replyTo: id }),
    refresh, list: outline.refresh, life: life.signal, navigate, closed, room: () => room,
  });
  dismissMenus = menus.dismiss;
  outline.bindMenus(menus, signal);
  const restoreTab = () => knowledge?.restoreEntry() || team?.restoreEntry();
  settings = settingsPage(page, signal, session, outline, dismissMenus, restoreTab, cancelPendingSearch);
  if (history.state?.clewSettings) settings();
  if (!topicId) {
    offerForYou(summary || null, signal);
    menus.start();
    if (!summary) return;
    const start = async () => {
      const { mountSummary } = await import('./summary.mjs');
      if (signal.aborted) return;
      reload = mountSummary(session, summary, signal, failed, outline.summaryCounts, notice.clear);
      return reload();
    };
    let loading;
    reload = () => loading ??= start().catch(failed).finally(() => { loading = null; });
    return reload();
  }
  const place = readingPlace(messages, bootstrap, topicId, signal, transfer?.place);
  rememberPlace = place.remember;
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  if (topicOnly) selection.id = null;
  let writer;
  if (!session.windowView) knowledge = knowledgePage(page, signal, session, {
    topicId, refresh, navigate, dismissMenus: menus.dismiss, pinMenu: menus.pinMenu, mountPhoneNav, cancelPendingSearch,
  });
  if (!session.windowView) team = teamPage(page, signal, session, {
    topicId, refresh, dismissMenus: menus.dismiss, mountPhoneNav, cancelPendingSearch,
    message: actor => writer?.message(actor), navigate: href => navigate(href),
  });
  const paint = mountCards(messages, signal, { ...session, refresh, place, topicOnly, closed, threadRows,
    away: (topic, root) => session.windows?.away(topic, root) }, outline.refresh, {
    signal, refresh, place, openReply: (id, done) => writer.answer(id, done),
  });
  const room = { ...session, topicId, refresh, signal, place, more: menus.more,
    messages: () => currentMessages, handoff: () => writer?.handoff(), get primary() { return writer?.primary(); } };
  const fold = mountFolds(messages, signal, room, topicId, place, menus, searchTarget);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, topicOnly, place, host: messages, paint,
    failed: error => { if (denied(error)) expired(); } });
  room.paging = paging;
  let deferred, currentMessages;
  const read = reader({ prepare: paging.prepare, api, bootstrap, live: session.live, topicId, messageId,
    selection, signal, changed, preview(views, opening) {
      if (!page.hidden && !page.hasAttribute('data-new-thread')) paging.preview(views, opening);
    } });
  function changed(update) {
    // Live can see a new root before Send has a receipt. Leave the reader
    // in place until Close or a confirmed navigation, keeping only one update.
    if (page.hasAttribute('data-new-thread')) {
      deferred = update;
      return;
    }
    const { views, opening, initial } = update;
    title.textContent = views.topic.title;
    document.title = views.topic.title + ' · Clew';
    if (initial) timing?.burstAnswered();
    // Set the actions' height before paging records the first visible line.
    // Adding New afterwards would look like a late header pushing it down.
    page.dataset.topic = topicId;
    const activity = views.topic.activity_ms;
    get('topic-views').querySelector('.topic-summary').textContent =
      activity > 0 ? 'Last ' + shownTime(activity) : '';
    knowledge?.topic(views.topic);
    if (initial) get('new-thread').hidden = Boolean(session.windowView || views.topic.archived || views.topic.replaced_by);
    room.views = views;
    room.commit = opening.commit;
    currentMessages = forYouMessages = views.messages;
    // Remove the empty-page notice before paging anchors the first card.
    // Otherwise the reading spacer preserves the old notice's height.
    status.textContent = write && !views.messages.size ? 'Nothing here yet' : '';
    notice.clear(views.messages.size > 0);
    const thread = paging.update(views, opening, initial);
    if (initial && thread?.messages.length) timing?.cardsShown(topicId);
    window[inspection] = () => workingSet(views, messages.querySelectorAll('.message-card').length);
    messages.removeAttribute('aria-busy');
    if (!initial) return team?.update();
    const away = session.windows?.away(topicId, thread?.id);
    if (!session.windowView) offerPins(signal, { topicId, workspaceId: views.topic.workspace_id, place,
      hasWriter: Boolean(thread && !away) });
    offerForYou(views.topic.workspace_id, signal);
    teamCards = mountTeamCards(page, signal, session, {
      topicId, workspace: views.topic.workspace_id, dismissMenus: menus.dismiss, showForYou: openForYou,
      cancelPendingSearch,
      openMessage(topic, message, asReply) {
        const url = new URL('/clew/', location.href);
        url.searchParams.set('topic', topic);
        if (message) url.searchParams.set('message', message);
        void navigate(url.href, { replyTo: asReply ? message : null });
      },
    });
    // List reads must not compete with the first message. A rapid Back
    // or another visit can retire this run before its first painted frame.
    const cancel = afterPaint(window, () => {
      if (signal.aborted) return;
      // On reload restore only the top page. Otherwise a tab and Settings
      // each make the other inert, leaving the reading column blank.
      if (!history.state?.clewSettings) restoreTab();
      menus.start();
      if (!session.windowView) outline.show(views.topic.workspace_id);
    });
    signal.addEventListener('abort', cancel, { once: true });
    if (away) {
      page.dataset.away = '';
      get('new-thread').hidden = true;
      get('show-window').hidden = false;
      get('show-window').addEventListener('click', () => session.windows.focus(topicId, thread.id), { signal });
      timing?.report(session, signal, opening);
      return;
    }
    const expectedRoot = session.windowView?.ticket.root ?? transfer?.root;
    if (expectedRoot && thread?.id !== expectedRoot) {
      unavailable();
      return;
    }
    // The journal and reader share this selection. Never borrow a public
    // target from a different thread when this one is read-only.
    selection.id = thread ? publicTarget(thread, selection.id) : null;
    if (!thread && !messageId && !topicOnly) history.replaceState({ ...history.state, clewTopic: topicId }, '');
    if (replyTo && (selection.id !== replyTo || views.messages.get(replyTo)?.withdrawal)) {
      reply.dataset.journal = 'read-only';
      reply.textContent = 'That message is no longer available for a reply.';
      timing?.report(session, signal, opening);
      return;
    }
    if (!messageId && thread) place.rememberReply(selection.id);
    const priorThread = thread?.id;
    topicWriter = writer = mountWriting(reply, { ...session, topicId, threadId: priorThread, transfer, editor: opening.editor, signal, refresh,
      // A reopened reply uses the current window. Never retain the first
      // history page in the writer after it has been replaced.
      messages: () => currentMessages, selection, commit: opening.commit }, {
      write, remember: place.remember, closePanels: outline.close,
      resume() {
        if (deferred) changed(deferred);
        deferred = null;
      },
      published(id, target) {
        if (signal.aborted || location.href !== visitURL) return;
        const destination = new URL(visitURL);
        destination.searchParams.set('message', id);
        void navigate(destination.href, { previous: target || priorThread });
      },
    });
    keepReply = async () => (!room.keep || await room.keep()) && writer.keep();
    session.windowView?.bind(room);
    writer.ready.then(() => {
      if (replyTo && !signal.aborted) get('inline-writing-body')?.focus();
      timing?.report(session, signal, opening);
    }, error => timing?.report(session, signal, null, error));
  }
  const confirmed = () => {
    // A retry can confirm the same commit without another paint.
    if (signal.aborted || !notice.topicFailed) return;
    notice.clear();
    status.textContent = write && !messages.childElementCount ? 'Nothing here yet' : '';
  };
  reload = () => read().then(confirmed, failed);
  await reload();
}

function refresh() {
  if (life.signal.aborted) return;
  void outline?.refresh();
  void teamCards?.update();
  return reload?.();
}
async function navigate(href, { write = false, previous, replyTo, searchTarget, transfer, departed, closed } = {}) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (teamCards?.canClose() === false || forYou && !await forYou.keep() || !departed && keepReply && !await keepReply()) {
    // Back and Forward have already changed the address. Keep it paired
    // with the visible draft if the device could not retain the writing.
    if (step === navigation && !life.signal.aborted) {
      outline.close();
      const list = get('all-threads');
      if (!list.hidden && href) list.dispatchEvent(new Event('dismiss'));
      if (location.href !== visitURL) history.pushState(null, '', visitURL);
    }
    return;
  }
  if (life.signal.aborted || step !== navigation) return;
  if (previous && history.state?.clewReply?.id !== previous) {
    // Keep the original URL and its reading position when the reply was
    // recorded. For an unpinned visit, Back still needs a destination.
    const from = new URL(visitURL);
    if (!from.searchParams.has('message')) {
      from.searchParams.set('message', previous);
      history.replaceState(history.state, '', from);
    }
  }
  if (href && new URL(href).pathname === '/') return location.assign(href);
  if (href) history.pushState(closed ? { clewTopic: hasTopic } : null, '', href);
  void open(timing, write, replyTo, searchTarget, transfer, closed).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', () => {
  closeWriting();
  expired();
}, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
// The keyboard can shrink or pan the visible area independently of
// the layout viewport. Only watch the geometry while there is a note.
function connectionNote(note) {
  const failure = () => page.dataset.summary ? 'Couldn’t refresh this summary.' : 'Couldn’t refresh this topic.';
  const topics = get('topics-failure');
  let watch, showing, waiting = false, topicFailed = false, listFailed = false;
  function place() {
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? innerHeight);
    const box = reply.querySelector('.reply-box')?.getBoundingClientRect();
    const { height, left, right } = note.getBoundingClientRect();
    let y = bottom - 24 - height;
    // On phones the fixed message actions replace For you. Use their real
    // bounds, including safe-area padding, without moving the reading column.
    const actions = document.body.hasAttribute('data-message-bar') && page.querySelector('.message-bar');
    const obstacle = actions && getComputedStyle(actions).position === 'fixed' ? actions : forYouButton;
    const button = obstacle.getBoundingClientRect();
    if (button.height && button.left < right && button.right > left && button.bottom > y) {
      y = Math.min(y, button.top - 12 - height);
    }
    if (box && box.bottom >= y) {
      const recipient = reply.querySelector('.reply-to')?.getBoundingClientRect();
      const start = recipient?.height ? recipient.top : box.top;
      if (start <= y + height) {
        const above = start - 12 - height;
        y = above >= top ? above : box.top - 12 - height;
      }
    }
    note.style.top = Math.max(top, y) + 'px';
  }
  function render(floating = Boolean(messages.querySelector('.message-card'))) {
    // The reader's Retry refreshes both reads. The list's own button only
    // retries the list. Leave the active control in place on repeated errors.
    const button = topicFailed ? retry : listFailed ? topics : null;
    const next = waiting ? 'reconnecting' : floating ? button : null;
    retry.hidden = !topicFailed || (floating && waiting);
    topics.hidden = !listFailed || (floating && (waiting || topicFailed));
    if (!floating && topicFailed) status.textContent = failure();
    if (showing === next) return;
    if (showing === retry) status.after(retry);
    if (showing === topics) title.before(topics);
    showing = next;
    if (waiting) note.textContent = 'Reconnecting. What you write is kept.';
    else if (next === retry) note.replaceChildren(failure(), retry);
    else if (next === topics) note.replaceChildren(topics);
    else {
      note.replaceChildren();
      watch?.abort();
      watch = undefined;
      return;
    }
    if (watch) return place();
    watch = new AbortController();
    const { signal } = watch;
    for (const source of [window, window.visualViewport]) {
      source?.addEventListener('resize', place, { signal });
      source?.addEventListener('scroll', place, { signal, passive: true });
    }
    const resize = new ResizeObserver(place);
    for (const node of [page, reply, note, forYouButton]) resize.observe(node);
    const actions = new MutationObserver(place);
    actions.observe(document.body, { attributeFilter: ['data-message-bar'] });
    signal.addEventListener('abort', () => { resize.disconnect(); actions.disconnect(); }, { once: true });
    place();
  }
  return {
    get topicFailed() { return topicFailed; },
    failed() {
      topicFailed = true;
      render();
    },
    clear(hasMessages) {
      // A list failure can outlast a visit or precede its first paint.
      if (!topicFailed && !listFailed) return;
      topicFailed = false;
      render(hasMessages);
    },
    listFailed(value) {
      if (listFailed === value) return;
      listFailed = value;
      render();
    },
    reconnecting(value) {
      if (waiting === value) return;
      waiting = value;
      render();
    },
  };
}
const notice = connectionNote(get('connection-note'));
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  reconnecting: notice.reconnecting,
  signal: life.signal, refresh, reading: () => page.dataset.summary ? refresh() : outline?.refresh(), expired, cover: hidden => {
    // The first paint or a live arrival can land while People is checking
    // the reader. Only a confirmed return may start the replacement read.
    if (!hidden) readWaitingCount();
    page.hidden = hidden || !get('load-error').hidden;
    if (search?.conceal) search.conceal(page.hidden);
    else if (page.hidden) closeSearch();
    if (page.hidden) {
      dismissMenus?.();
      forYouMessages = null;
      forYou?.conceal();
    } else {
      forYou?.reveal();
      knowledge?.resume();
    }
  },
}).then(async result => {
  if (life.signal.aborted) return;
  session = result;
  session.readingOptions = readingOptions(window, session.bootstrap);
  const { signal } = life;
  if (location.hash.startsWith('#thread-window=')) {
    const { windowView } = await loadMenus();
    if (signal.aborted) return;
    session.windowView = windowView(session, signal, navigate);
    if (!session.windowView) return expired();
  }
  outline = mountOutline(session, signal, id => {
    const url = new URL('/clew/', location.origin);
    url.searchParams.set('topic', id);
    void navigate(url.href, { write: true });
  }, error => {
    if (!denied(error)) return false;
    expired();
    return true;
  }, notice.listFailed);
  page.addEventListener('click', event => {
    const link = event.target.closest('#outcome-name[href], #summary a[href], #latest a[href], #people a[data-person], #outline a[data-topic-id], #messages a.message-link, .message-answered-in a, #threads a[data-thread-id], #topic-list a[data-thread-id], #all-threads a[data-thread-id]');
    if (!link || event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (link.origin !== location.origin || link.pathname !== '/clew/' &&
        !((link.dataset.person || link.closest('#summary')) && link.pathname === '/') || link.target || link.hasAttribute('download')) return;
    event.preventDefault();
    if (link.dataset.threadId && session.windows?.focus(page.dataset.topic, link.dataset.threadId)) return;
    if (session.windowView) {
      window.open(link.href, '_blank', 'noopener');
      return;
    }
    // Only a thread row resumes a refused return. An explicit message
    // link or Reply still addresses the exact message that was chosen.
    const transfer = link.dataset.threadId && pendingReturn(session.bootstrap, page.dataset.topic, link.dataset.threadId);
    const destination = new URL(link.href);
    if (transfer) destination.searchParams.set('message', transfer.target);
    void navigate(destination.href, { transfer });
  }, { signal });
  window.addEventListener('popstate', () => {
    if (teamCards?.keepTeamOnBack(visitURL)) return;
    if (visit && location.href === visitURL && settings?.()) return;
    // The thread list has its own history entry within a visit. No new
    // opening, journal handoff or scroll reset when going Back to the reader.
    const list = get('all-threads');
    if (visit && location.href === visitURL && (knowledge?.restoreEntry() || team?.restoreEntry())) return;
    if (visit && location.href === visitURL && (!list.hidden || history.state?.clewThreads)) {
      list.dispatchEvent(new Event('restore'));
    } else void navigate();
  }, { signal });
  retry.addEventListener('click', refresh, { signal });
  // One opener in reading order, beside the brand or between the phone controls.
  const narrow = matchMedia('(max-width: 1199px)');
  const positionSearch = () => {
    if (narrow.matches) get('phone-nav').firstElementChild.after(searchButton);
    else get('new-topic').after(searchButton);
  };
  positionSearch();
  narrow.addEventListener('change', positionSearch, { signal });
  bindSearchButton(searchButton, signal);
  window.addEventListener('keydown', event => {
    if (session.windowView || event.isComposing || event.defaultPrevented || event.keyCode === 229) return;
    const { key, code, altKey, metaKey, ctrlKey } = event;
    if (commandLetter({ key, code, altKey, metaKey, ctrlKey }, 'k', onMac()) &&
        (search || event.shiftKey || !typingField(event.target)) && !page.hidden &&
        (search || !document.querySelector('dialog[open]'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (search?.focus) search.focus();
      else if (!search) {
        const button = [...page.querySelectorAll('.clew-phone-nav > button[aria-haspopup="dialog"]')]
          .find(control => control.getClientRects().length && !control.closest('[inert]')) ?? searchButton;
        const focused = document.activeElement;
        const opener = focused && focused !== document.body && !focused.closest('[inert]') ? focused : button;
        searchRequests.get(button)(searchOrigin(opener));
      }
    } else if (search && !search.focus && (key === 'Enter' || key === 'Escape') &&
        !altKey && !metaKey && !ctrlKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'Enter') search.enter = true;
      else closeSearch();
    }
  }, { signal, capture: true });
  mountKeys(page, signal, { navigate, reveal: outline.reveal });
  forYouButton.addEventListener('click', openForYou, { signal });
  const off = session.live?.listen(event => {
    const arrivalsChanged = event.attention && forYouArrivals(event.attention, event.seq);
    const waitingChanged = event.kind === 'commit' &&
      (event.forYouChanged ?? (event.contentChanged !== false));
    if (arrivalsChanged || waitingChanged || event.kind === 'commit' && event.readingChanged) {
      // Until the next thread paint the old delivery can have stale access.
      forYouMessages = null;
      const countsFromPanel = forYou?.refresh();
      if (waitingChanged && !countsFromPanel) readWaitingCount();
    }
  });
  if (off) signal.addEventListener('abort', off, { once: true });
  page.dataset.ready = 'true';
  navigate(undefined, { transfer: session.windowView?.ticket });
}).catch(expired);
