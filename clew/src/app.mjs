import { warmPieces } from './pieces.mjs';
import { latestPress, pieceFailed, reopen, takeReturn, watchPieces } from './recovery.mjs';
import { offerPins } from './pins-load.mjs';
import { afterPaint } from '../../web/after-paint.mjs';
import { mountOutline } from './outline.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
import { build, ClewOpening, observeVisibility } from './opening.mjs';
import { sendClock, sentCard } from './send-timing.mjs';
import { timingCall } from '../../web/action-timing.mjs';
import { openingOfflineWords, openingReadOptions, openingRetries, openingTeamWords, openingTopicWords } from './opening-retry.mjs';
import { readingOptions } from './reading-options.mjs';
import { settingsPage } from './settings-load.mjs';
import { connect } from './session.mjs';
import { refreshQueue } from './refresh.mjs';
import { waitingCount } from './waiting-count.mjs';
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
import { refreshLines } from './refresh-status.mjs';
import { mountReply, replyTarget } from './reply.mjs';
import { pendingReturn } from './window-return.mjs';
import { mountWriting, writingJournal, closeWriting } from './new-thread.mjs';
import { teamAskWords } from './feed-ask.mjs';
import { paintAskWords, showSuggested } from './ask.mjs';
import { mountTeamCards } from './team-cards-load.mjs';
import { refreshesContent } from '../../web/live.mjs';
import { commandLetter, onMac, typingField } from '../../web/writing-input.mjs';
import { inlineWords, parseBlocks } from '../../web/message-format.mjs';
import { fullAppPath } from './full-app-links.mjs';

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
const entry = new URL(location.href);
const handoff = fullAppPath(entry);
let cold = !handoff && entry.searchParams.get('topic') ? new ClewOpening('cold', visibility) : null;
let pins, knowledge, team, teamCards, visit, session, settings, outline, reload, keepReply, dismissMenus, visitURL, navigation = 0;

let forYouWriterRetired = Promise.resolve();
let forYou, forYouWorkspace, forYouMessages, topicWriter, countsStarted = false, countsSequence = -1, addressed;
const forYouButton = get('for-you'), retry = get('retry');

function forYouArrivals(counts, sequence) {
  if (life.signal.aborted || !Number.isSafeInteger(sequence) || sequence < countsSequence ||
      !Number.isSafeInteger(counts?.addressed)) return;
  countsSequence = sequence;
  const arrivalsChanged = addressed !== undefined && addressed !== counts.addressed;
  addressed = counts.addressed;
  return arrivalsChanged;
}

const waiting = waitingCount(life.signal, async options => {
  const value = await session.api.view('for_you', {}, options);
  return checkedView(value, session.bootstrap.instance_id).count;
}, count => {
  forYouButton.toggleAttribute('data-waiting', count > 0);
  get('for-you-waiting').textContent = count > 0 ? ' ' + count : '';
});

function readWaitingCount(readClass = 'background') {
  if (countsStarted && !session.api.peopleChecking) void waiting.refresh(readClass);
}

function answeredForYou(result, timing) {
  readWaitingCount('foreground');
  return refreshSaved(result, timing);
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
  const requested = latestPress(signal, forYouButton);
  forYouButton.setAttribute('aria-busy', 'true');
  try {
    const module = await import('./for-you.mjs');
    if (!requested()) return;
    forYou = await module.openForYou({
      requested, parent: page, opener: forYouButton, session, workspace: forYouWorkspace, visit: signal,
      navigate: href => navigate(new URL(href, location.href).href), replyTo: writeForYouReply,
      waitingRail: outline.waitingRail, showWaits: outline.showWaits,
      usable: () => !session.api.peopleChecking && !page.hidden,
      panelRead: waiting.panelRead, answered: answeredForYou, loaded: id => forYouMessages?.get(id),
      snoozed: () => readWaitingCount('foreground'),
    });
  } catch {
    if (requested()) pieceFailed('For you', signal);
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
      messages: () => new Map([[target.id, target]]), journal: lease.journal,
      refresh(result, timing) {
        // For you can answer a different topic while the reader stays put.
        if (item.topic_id !== page.dataset.topic) {
          timingCall(timing, 'finish', 'incomplete', 'unknown');
          timing = undefined;
        }
        return result?.answered_ask?.id === target.id ? answeredForYou(result, timing) : refreshSaved(result, timing);
      },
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
    pieceFailed('Search', signal);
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

function leave() {
  closeSearch();
  rememberPlace = null;
  if (visit) leaveFormattedText();
  visit?.abort();
  pins = knowledge = team = teamCards = keepReply = forYou = topicWriter = null;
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
async function open(timing, write, replyTo, searchTarget, transfer, closed, sent, renameTo) {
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
  const returning = takeReturn(bootstrap);
  if (returning?.writing) write = true;
  const sidebar = returning?.piece.name === 'New topic' || returning?.piece.name === 'Menu' && returning.piece.topic
    ? { piece: returning.piece, current: latestPress(signal) } : null;
  watchPieces(page, session, signal, async () => {
    if (teamCards?.canClose() === false || forYou && !await forYou.keep() || keepReply && !await keepReply()) return false;
    rememberPlace?.();
    return !signal.aborted && location.href === visitURL;
  });
  const query = new URLSearchParams(location.search);
  const topicId = query.get('topic'), messageId = query.get('message') || returning?.thread;
  const topicOnly = !!topicId && !messageId && history.state?.clewTopic === topicId;
  messages.setAttribute('aria-busy', 'true');
  status.textContent = '';
  const summary = !topicId && query.get('outcome');
  if (summary) page.dataset.summary = summary;
  outline.select(topicId, summary, sidebar);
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
    notice.failed(error);
    // A refused first opening has no after-paint callback to start the list.
    if (topicId && !page.dataset.topic && !session.windowView && !api.signedOut &&
        readFailure(error).code === 'VIEW_TOO_LARGE') outline.show();
  };
  let place;
  const threadRows = new WeakMap();
  const menus = mountMenus(page, signal, session, { threadRows, topicPlace: outline.topicPlace,
    async keepDraft() {
      if (teamCards?.canClose() === false || forYou && !await forYou.keep()) return false;
      if (signal.aborted || !topicWriter) return !signal.aborted;
      if (room.keep && !await room.keep()) return false;
      return !signal.aborted && topicWriter.flush();
    },
    reply: id => navigate(new URL('/clew/?' + new URLSearchParams({ topic: topicId, message: id }),
      location.href).href + (session.windowView ? location.hash : ''), { replyTo: id }),
    refresh, list: outline.refresh, life: life.signal, navigate, closed, room: () => room,
    renamePlace() {
      const inset = get('held').firstElementChild.getBoundingClientRect().bottom;
      const anchor = place?.visible(inset);
      if (anchor) return draw => place.paint(draw, false, null, anchor);
    },
  });
  dismissMenus = menus.dismiss;
  outline.bindMenus(menus, signal);
  const restoreTab = () => knowledge?.restoreEntry() || team?.restoreEntry() || pins?.restoreEntry();
  settings = settingsPage(page, signal, session, outline, dismissMenus, restoreTab, cancelPendingSearch);
  if (history.state?.clewSettings) settings();
  if (!topicId) {
    offerForYou(summary || null, signal);
    menus.start();
    if (returning && !sidebar) afterPaint(window, () => { if (!signal.aborted) void reopen(returning.piece, null, menus, signal); });
    if (!summary) return;
    const start = async () => {
      const { mountSummary } = await import('./summary.mjs').catch(error => {
        pieceFailed('Summary', signal);
        throw error;
      });
      if (signal.aborted) return;
      reload = mountSummary(session, summary, signal, failed, outline.summaryCounts, notice.clear);
      return reload();
    };
    let loading;
    reload = () => loading ??= start().catch(failed).finally(() => { loading = null; });
    return reload();
  }
  place = readingPlace(messages, bootstrap, topicId, signal, transfer?.place);
  rememberPlace = place.remember;
  const selection = replyTarget(bootstrap, topicId, returning && place.replyId || messageId || place.replyId);
  if (topicOnly) selection.id = null;
  let writer;
  if (!session.windowView) knowledge = knowledgePage(page, signal, session, {
    topicId, refresh, navigate, dismissMenus: menus.dismiss, mountPhoneNav, cancelPendingSearch,
  });
  if (!session.windowView) team = teamPage(page, signal, session, {
    topicId, refresh, dismissMenus: menus.dismiss, mountPhoneNav, cancelPendingSearch,
    message: actor => writer?.message(actor), navigate: href => navigate(href),
    restoreCards: returning?.piece.name === 'Team cards' && history.state?.clewTeam,
  });
  const statusLine = refreshLines(signal, session, () => room.views, words => {
    if (!signal.aborted) status.textContent = words;
  });
  const paint = mountCards(messages, signal, { ...session, statusLine, refresh, place, topicOnly, closed, threadRows,
    checkHands: () => read(true).catch(failed),
    away: (topic, root) => session.windows?.away(topic, root) }, outline.refresh, {
    signal, refresh, refreshSaved, place, openReply: (id, done) => writer.answer(id, done),
    revealMoved: id => fold.reveal(id),
    confirmEdit: source => paging.confirmEdit(source),
  });
  const room = { ...session, statusLine, topicId, refresh, refreshSaved, signal, place, more: menus.more,
    quote: (item, excerpt) => writer?.quote(item, excerpt),
    messages: () => currentMessages, handoff: () => writer?.handoff(), get primary() { return writer?.primary(); } };
  const fold = mountFolds(messages, signal, room, topicId, place, menus, searchTarget);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, topicOnly, place, host: messages, paint,
    refreshes: session.refreshes, failed: error => { if (denied(error)) expired(); } });
  room.paging = paging;
  let deferred, currentMessages;
  const read = reader({ prepare: paging.prepare, api, bootstrap, live: session.live, topicId, messageId,
    pinnedSource: item => pins?.watches(item),
    pinsChanged: session.windowView ? null : hits => pins?.refresh(hits),
    selection, signal, changed, visible: () => !document.hidden, refreshes: session.refreshes, warn: notice.failed, confirmed, openingRetries: session.openingRetries,
    waiting(value) {
      if (signal.aborted) return;
      notice.opening(value);
      if (value) void outline.show();
    },
    preview(views, opening) {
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
    pins?.updateTopic();
    if (initial) get('new-thread').hidden = Boolean(session.windowView || views.topic.archived || views.topic.replaced_by);
    if (initial && !session.windowView) pins = offerPins(page, signal, { ...session, statusLine }, {
      topicId, workspaceId: views.topic.workspace_id, place, mountPhoneNav, cancelPendingSearch, dismissMenus,
      navigate(topic, message) {
        const destination = new URL('/clew/', location.href);
        destination.searchParams.set('topic', topic);
        if (message) destination.searchParams.set('message', message);
        return navigate(destination.href);
      },
    });
    room.views = views;
    if (!initial) statusLine.recheck();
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
    offerForYou(views.topic.workspace_id, signal);
    teamCards = mountTeamCards(page, signal, session, {
      topicId, workspace: views.topic.workspace_id, dismissMenus: menus.dismiss, showForYou: openForYou,
      cancelPendingSearch, paintAskWords, showSuggested,
      teamAskWords: row => teamAskWords(row, currentMessages, topicId, bootstrap.actor),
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
      if (closed?.result || session.windowView) menus.start();
      if (renameTo && thread?.id === renameTo) menus.rename(renameTo);
      const restore = returning && (!returning.thread || returning.thread === thread?.id);
      if (!session.windowView) outline.show(views.topic.workspace_id, restore ? sidebar : null);
      if (restore && !sidebar) {
        if (returning.piece.name === 'Pinned' && pins) void pins.open(returning.piece.key, { focusTitle: true });
        else void reopen(returning.piece, room, menus, signal);
      }
    });
    signal.addEventListener('abort', cancel, { once: true });
    if (session.windows?.away(topicId, thread?.id)) {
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
    topicWriter = writer = mountWriting(reply, { ...session, topicId, threadId: priorThread, transfer, signal, refresh: refreshSaved,
      editor: opening.editor, replyEditor: opening.replyEditor,
      // A reopened reply uses the current window. Never retain the first
      // history page in the writer after it has been replaced.
      messages: () => currentMessages, selection, commit: opening.commit }, {
      write, remember: place.remember, closePanels: outline.close,
      resume() {
        if (deferred) changed(deferred);
        deferred = null;
      },
      published(id, target, clock) {
        if (signal.aborted || location.href !== visitURL) return timingCall(clock, 'finish', 'incomplete', 'retired');
        const destination = new URL(visitURL);
        destination.searchParams.set('message', id);
        void navigate(destination.href, { previous: target || priorThread, sent: clock && { id, timing: clock } });
      },
    });
    keepReply = async () => (!room.keep || await room.keep()) && writer.keep();
    session.windowView?.bind(room);
    // A writer can recover through Retry after its initial promise failed.
    // Queue the first hint only after a painted, writable thread exists.
    if (thread?.messages.length && !session.windowView) {
      const ready = new MutationObserver(schedule);
      function schedule() {
        if (reply.dataset.journal !== 'ready') return;
        ready.disconnect();
        const cancel = afterPaint(window, () => {
          if (!signal.aborted && !page.hidden && reply.dataset.journal === 'ready' &&
              messages.querySelector('.message-card')) void warmPieces(document, life.signal);
        });
        signal.addEventListener('abort', cancel, { once: true });
      }
      ready.observe(reply, { attributeFilter: ['data-journal'] });
      signal.addEventListener('abort', () => ready.disconnect(), { once: true });
      schedule();
    }
    writer.ready.then(() => {
      if (replyTo && !signal.aborted) get('inline-writing-body')?.focus();
      timing?.report(session, signal, opening);
    }, error => timing?.report(session, signal, null, error));
  }
  function confirmed() {
    // A retry can confirm the same commit without another paint.
    if (signal.aborted || !notice.topicFailed) return;
    notice.clear();
    status.textContent = write && !messages.childElementCount ? 'Nothing here yet' : '';
  }
  reload = (direct, receipt) => {
    const loaded = direct ? read.foreground(receipt?.timing) : read();
    return receipt ? loaded.then(() => sentCard(messages, receipt, room.messages), failed) : loaded.catch(failed);
  };
  await reload(Boolean(sent), sent);
}

function refreshSaved(result, timing) {
  const sent = timing && { id: result?.message_id, timing };
  if (sent && (!page.dataset.topic || !reload)) timingCall(timing, 'finish', 'incomplete', 'unknown');
  return refresh(true, sent);
}

function refresh(direct = false, sent) {
  if (life.signal.aborted) return;
  void outline?.refresh();
  void teamCards?.update();
  return reload?.(direct === true, sent);
}
async function navigate(href, { write = false, previous, replyTo, searchTarget, transfer, departed, closed, sent, renameTo } = {}) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (teamCards?.canClose() === false || forYou && !await forYou.keep() || !departed && keepReply && !await keepReply()) {
    timingCall(sent?.timing, 'finish', 'incomplete', 'cancelled');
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
  if (life.signal.aborted || step !== navigation) return timingCall(sent?.timing, 'finish', 'incomplete', 'retired');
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
  void open(timing, write, replyTo, searchTarget, transfer, closed, sent, renameTo).catch(error => {
    timingCall(sent?.timing, 'finish', 'incomplete', 'retired');
    if (error?.name !== 'AbortError') expired();
  });
}

window.addEventListener('pagehide', () => {
  closeWriting();
  expired();
}, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
// The keyboard can shrink or pan the visible area independently of
// the layout viewport. Only watch the geometry while there is a note.
function connectionNote(note) {
  let tooLarge = false;
  const failure = () => opening === 'offline' ? openingOfflineWords : opening ? openingTopicWords : page.dataset.summary ? 'Couldn’t refresh this summary.' :
    tooLarge ? 'This topic is too large to open. Choose another topic, or retry.' : 'Couldn’t refresh this topic.';
  const topics = get('topics-failure');
  let watch, showing, waiting = false, opening = false, topicFailed = false, listFailed = false;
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
    const showRetry = opening || topicFailed;
    const button = showRetry ? retry : listFailed ? topics : null;
    const reconnect = waiting && opening !== 'offline';
    const next = reconnect ? 'reconnecting' : floating ? button : null;
    retry.hidden = !showRetry || (floating && reconnect);
    topics.hidden = !listFailed || (floating && (reconnect || showRetry));
    if (!floating && showRetry) status.textContent = failure();
    if (showing === next) {
      if (next === retry) note.firstChild.data = failure();
      return;
    }
    if (showing === retry) status.after(retry);
    if (showing === topics) title.before(topics);
    showing = next;
    if (reconnect) note.textContent = 'Reconnecting. What you write is kept.';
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
    get openingActive() { return opening; },
    opening(value) {
      if (opening === value) return;
      opening = value;
      page.toggleAttribute('data-opening-retry', Boolean(value));
      if (!value && [openingTopicWords, openingOfflineWords].includes(status.textContent)) status.textContent = '';
      render();
    },
    failed(error) {
      tooLarge = readFailure(error).code === 'VIEW_TOO_LARGE';
      topicFailed = true;
      render();
    },
    clear(hasMessages) {
      // A list failure can outlast a visit or precede its first paint.
      if (!topicFailed && !listFailed && !opening) return;
      topicFailed = opening = false;
      page.removeAttribute('data-opening-retry');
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
// Replace a pasted full-app address before Clew reads a topic or claims its draft.
if (handoff) location.replace(handoff);
else connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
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
  session.openingRetries = openingRetries(document, life.signal);
  session.openingReadOptions = openingReadOptions;
  session.openingTeamWords = openingTeamWords;
  session.refreshes = refreshQueue(session.api);
  session.sendClock = sendClock(session, life.signal, build);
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
    const link = event.target.closest('#outcome-name[href], #summary a[href], #latest a[href], #people a[data-person], #outline a[data-topic-id], #messages a.message-link, .message-answered-in a, #threads a[data-thread-id], #next-for-you a[data-thread-id], #topic-list a[data-thread-id], #all-threads a[data-thread-id]');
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
    if (visit && location.href === visitURL && (knowledge?.restoreEntry() || team?.restoreEntry() || pins?.restoreEntry())) return;
    if (visit && location.href === visitURL && (!list.hidden || history.state?.clewThreads)) {
      list.dispatchEvent(new Event('restore'));
    } else void navigate();
  }, { signal });
  retry.addEventListener('click', () => {
    const opening = notice.openingActive;
    void refreshSaved();
    if (opening) void outline.retryOpening();
  }, { signal });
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
  mountKeys(page, signal, { navigate, reveal: outline.reveal, topicFolder: outline.topicFolder });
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
