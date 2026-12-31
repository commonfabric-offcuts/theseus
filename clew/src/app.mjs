import { afterPaint } from '../../web/after-paint.mjs';
import { mountOutline } from './outline.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { connect } from './session.mjs';
import { reader, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { publicTarget } from './threads.mjs';
import { readingPlace } from './reading-place.mjs';
import { threadHistory } from './history.mjs';
import { mountMenus } from './menu-load.mjs';
import { mountFolds } from './folds.mjs';
import { mountKeys } from './keys.mjs';
import { mountCards } from './cards.mjs';
import { mountReply, replyTarget } from './reply.mjs';
import { mountWriting, writingJournal } from './new-thread.mjs';

const get = id => document.getElementById(id);
const page = get('clew'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const denied = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
let visit, session, outline, reload, keepReply, dismissMenus, visitURL, navigation = 0;

let forYouWriterRetired = Promise.resolve();
let forYou, forYouWorkspace, topicWriter, countsStarted = false, countsSequence = -1, addressed, countRead;
const forYouButton = get('for-you');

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
  void session.api.view('for_you', {}, { signal, readClass: 'background' })
    .then(value => {
      if (!signal.aborted) showWaitingCount(checkedView(value, session.bootstrap.instance_id).count);
    }).catch(() => {});
}

function offerForYou(workspace, signal) {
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
      updateWaitCount: showWaitingCount,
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
    if (item.topic_id === page.dataset.topic && topicWriter) {
      lease = await topicWriter.borrow(target.id);
    } else {
      const journal = await writingJournal(session.bootstrap, item.topic_id, signal);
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

const pinLayouts = new Map();

function offerPins(signal, { topicId, workspaceId, place }) {
  const rail = get('pins-rail'), entry = get('open-pins');
  page.querySelector('.topic-tabs [data-more]')?.after(entry);
  const saved = pinLayouts.get(topicId);
  if (saved) rail.style.minHeight = saved.height + 'px';
  rail.hidden = false;
  const { api, bootstrap } = session;
  const current = () => !signal.aborted && !api.peopleChecking && !page.hidden && page.dataset.topic === topicId;
  const buttons = [...rail.querySelectorAll('[data-pins]'), entry];
  const busy = value => buttons.forEach(button => button.toggleAttribute('aria-busy', value));
  let pins, opening, summary, version = 0;
  const showCount = pieces => {
    entry.hidden = !pieces.length;
    entry.textContent = 'Pinned' + (pieces.length ? ' ' + pieces.length : '');
  };
  async function readSummary() {
    const stamp = ++version;
    const result = checkedView(await api.view('topic_pins', { topic_id: topicId },
      { signal, readClass: 'background', whileBusy: current }), bootstrap.instance_id);
    if (!current() || stamp !== version) return;
    if (result.topic_id !== topicId || !Array.isArray(result.pins)) throw Error('Couldn’t verify pinned pieces.');
    summary = result.pins;
    showCount(summary);
    pins?.update(summary);
  }
  signal.addEventListener('abort', () => {
    rail.hidden = entry.hidden = true;
    rail.style.minHeight = '';
    entry.textContent = 'Pinned';
    busy(false);
  }, { once: true });
  async function open(button) {
    if (opening || !current()) return;
    try {
      if (!pins) {
        busy(true);
        opening = import('./pinned-pieces.mjs');
        const module = await opening;
        signal.throwIfAborted();
        pins = module.mountPins({ page, rail, entry, signal, session, topicId, workspaceId, place, current,
          initialPins: summary, compactOpen: saved?.compact ?? false,
          onSummary: pieces => { version++; summary = pieces; showCount(pieces); },
          remember: (height, compact) => pinLayouts.set(topicId, { height, compact }),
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
    if (event.detail === topicId) void readSummary().catch(() => {});
  }, { signal });
  const cancel = afterPaint(window, () => {
    if (!current()) return;
    void readSummary().then(() => {
      if (current() && saved && rail.getBoundingClientRect().width) return open();
    }).catch(() => {}); // The rail can retry on demand.
  });
  signal.addEventListener('abort', cancel, { once: true });
}

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
  keepReply = forYou = topicWriter = null;
  forYouWorkspace = null;
  forYouButton.hidden = true;
  dismissMenus = null;
  reload = null;
  get('retry').hidden = true;
  visit = null;
  delete window[inspection];
  delete page.dataset.topic;
  delete reply.dataset.journal;
  messages.replaceChildren();
  reply.replaceChildren();
  get('current-thread').textContent = '';
  title.textContent = document.title = 'Clew';
}

function unavailable() {
  leave();
  outline?.clear();
  page.hidden = true;
  get('load-error').hidden = false;
}

function expired() {
  if (life.signal.aborted) return;
  life.abort();
  unavailable();
}

history.scrollRestoration = 'manual';
async function open(timing, write, replyTo) {
  if (life.signal.aborted) return;
  leave();
  const { api, bootstrap } = session;
  visit = new AbortController();
  visitURL = location.href;
  const { signal } = visit;
  api.openingTiming = timing;
  if (!get('load-error').hidden) {
    get('load-error').hidden = true;
    page.hidden = Boolean(api.peopleChecking);
  }
  const query = new URLSearchParams(location.search);
  const topicId = query.get('topic'), messageId = query.get('message');
  messages.setAttribute('aria-busy', 'true');
  status.textContent = '';
  outline.select(topicId);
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
    status.textContent = 'Couldn’t refresh this topic.';
    get('retry').hidden = false;
  };
  const menus = mountMenus(page, signal, session, {
    reply: id => navigate(new URL('/clew/?' + new URLSearchParams({ topic: topicId, message: id }),
      location.href).href, { replyTo: id }),
    refresh, list: outline.refresh,
  });
  dismissMenus = menus.dismiss;
  outline.bindMenus(menus, signal);
  if (!topicId) { offerForYou(null, signal); menus.start(); return; }
  const place = readingPlace(messages, bootstrap, topicId, signal);
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  let writer;
  const paint = mountCards(messages, signal, { ...session, refresh, place }, outline.refresh, {
    signal, refresh, place, openReply: (id, done) => writer.answer(id, done),
  });
  const room = { ...session, topicId, refresh, signal, place, more: menus.more,
    messages: () => currentMessages, get primary() { return writer?.primary(); } };
  const fold = mountFolds(messages, signal, room, topicId, place, menus);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, place, host: messages, paint,
    failed: error => { if (denied(error)) expired(); } });
  room.paging = paging;
  let deferred, currentMessages;
  const read = reader({ prepare: paging.prepare, api, bootstrap, live: session.live, topicId, messageId, selection, signal, changed });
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
    if (initial) {
      get('new-thread').hidden = Boolean(views.topic.archived || views.topic.replaced_by);
      offerPins(signal, { topicId, workspaceId: views.topic.workspace_id, place });
    }
    room.views = views;
    room.commit = opening.commit;
    currentMessages = views.messages;
    const thread = paging.update(views, opening, initial);
    if (initial && thread?.messages.length) timing?.cardsShown(topicId);
    window[inspection] = () => workingSet(views, messages.querySelectorAll('.message-card').length);
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    offerForYou(views.topic.workspace_id, signal);
    // List reads must not compete with the first message. A rapid Back
    // or another visit can retire this run before its first painted frame.
    const cancel = afterPaint(window, () => {
      if (signal.aborted) return;
      menus.start();
      outline.show(views.topic.workspace_id);
    });
    signal.addEventListener('abort', cancel, { once: true });
    // The journal and reader share this selection. Never borrow a public
    // target from a different thread when this one is read-only.
    if (thread) selection.id = publicTarget(thread, selection.id);
    if (replyTo && (selection.id !== replyTo || views.messages.get(replyTo)?.withdrawal)) {
      reply.dataset.journal = 'read-only';
      reply.textContent = 'That message is no longer available for a reply.';
      timing?.report(session, signal, opening);
      return;
    }
    if (!messageId) place.rememberReply(selection.id);
    const priorThread = thread?.id;
    topicWriter = writer = mountWriting(reply, { ...session, topicId, editor: opening.editor, signal, refresh,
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
    writer.ready.then(() => {
      if (replyTo && !signal.aborted) get('inline-writing-body')?.focus();
      timing?.report(session, signal, opening);
    }, error => timing?.report(session, signal, null, error));
  }
  const confirmed = () => {
    // A retry can confirm the same commit without another paint.
    if (signal.aborted || get('retry').hidden) return;
    get('retry').hidden = true;
    status.textContent = messages.childElementCount ? '' : 'No messages yet.';
  };
  reload = () => read().then(confirmed, failed);
  await reload();
}

function refresh() {
  if (life.signal.aborted) return;
  void outline?.refresh();
  return reload?.();
}
async function navigate(href, { write = false, previous, replyTo } = {}) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (forYou && !await forYou.keep() || keepReply && !await keepReply()) {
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
  if (href) history.pushState(null, '', href);
  void open(timing, write, replyTo).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
// The keyboard can shrink or pan the visible area independently of
// the layout viewport. Only watch the geometry while there is a note.
function connectionNote(note) {
  let watch;
  function place() {
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? innerHeight);
    const box = reply.querySelector('.reply-box')?.getBoundingClientRect();
    const height = note.offsetHeight;
    let y = bottom - 24 - height;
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
  return waiting => {
    if (waiting === Boolean(watch)) return;
    if (!waiting) {
      watch.abort();
      watch = undefined;
      note.textContent = '';
      return;
    }
    note.textContent = 'Reconnecting. What you write is kept.';
    watch = new AbortController();
    const { signal } = watch;
    for (const source of [window, window.visualViewport]) {
      source?.addEventListener('resize', place, { signal });
      source?.addEventListener('scroll', place, { signal, passive: true });
    }
    const resize = new ResizeObserver(place);
    for (const node of [page, reply, note]) resize.observe(node);
    signal.addEventListener('abort', () => resize.disconnect(), { once: true });
    place();
  };
}
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  reconnecting: connectionNote(get('connection-note')),
  signal: life.signal, refresh, reading: () => outline?.refresh(), expired, cover: hidden => {
    page.hidden = hidden || !get('load-error').hidden;
    if (page.hidden) {
      dismissMenus?.();
      forYou?.conceal();
    } else forYou?.reveal();
  },
}).then(result => {
  if (life.signal.aborted) return;
  session = result;
  const { signal } = life;
  outline = mountOutline(session, signal, error => {
    if (!denied(error)) return false;
    expired();
    return true;
  });
  page.addEventListener('click', event => {
    const link = event.target.closest('#outcome-name[href], #people a[data-person], #outline a[data-topic-id], #messages a.message-link, #threads a[data-thread-id], #all-threads a[data-thread-id]');
    if (!link || event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (link.origin !== location.origin || link.pathname !== '/clew/' &&
        !(link.dataset.person && link.pathname === '/') || link.target || link.hasAttribute('download')) return;
    event.preventDefault();
    void navigate(link.href);
  }, { signal });
  window.addEventListener('popstate', () => {
    // The thread list has its own history entry within a visit. No new
    // opening, journal handoff or scroll reset when going Back to the reader.
    const list = get('all-threads');
    if (visit && location.href === visitURL && (!list.hidden || history.state?.clewThreads)) {
      list.dispatchEvent(new Event('restore'));
    } else void navigate();
  }, { signal });
  get('retry').addEventListener('click', refresh, { signal });
  mountKeys(page, signal, { navigate, reveal: outline.reveal });
  forYouButton.addEventListener('click', openForYou, { signal });
  const off = session.live?.listen(event => {
    const arrivalsChanged = event.attention && forYouArrivals(event.attention, event.seq);
    const waitingChanged = event.kind === 'commit' &&
      (event.forYouChanged ?? (event.contentChanged !== false));
    if (arrivalsChanged || waitingChanged || event.kind === 'commit' && event.readingChanged) {
      const countsFromPanel = forYou?.refresh();
      if (waitingChanged && !countsFromPanel) readWaitingCount();
    }
  });
  if (off) signal.addEventListener('abort', off, { once: true });
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
