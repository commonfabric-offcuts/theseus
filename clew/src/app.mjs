import { reloader } from '../../web/live.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { connect } from './session.mjs';
import { reader, topics, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { publicTarget } from './threads.mjs';
import { readingPlace } from './reading-place.mjs';
import { threadHistory } from './history.mjs';
import { mountFolds } from './folds.mjs';
import { mountCards } from './cards.mjs';
import { holdReply, replyTarget } from './reply.mjs';
import { mountWriting } from './new-thread.mjs';

const get = id => document.getElementById(id);
const page = get('clew'), rail = get('outline'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const retryTopics = get('retry-topics');
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
history.scrollRestoration = 'manual';
let visit, session, reload, keepReply, visitURL, navigation = 0;

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
  keepReply = null;
  reload = null;
  retryTopics.hidden = true;
  retryTopics.disabled = false;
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
  rail.replaceChildren();
  page.hidden = true;
  get('load-error').hidden = false;
}

function expired() {
  if (life.signal.aborted) return;
  life.abort();
  unavailable();
}

function links(items, current) {
  rail.replaceChildren(...items.map(item => {
    const a = document.createElement('a');
    a.href = '/clew/?' + new URLSearchParams({ topic: item.id });
    a.dataset.topicId = item.id;
    a.textContent = item.title;
    if (item.id === current) a.setAttribute('aria-current', 'page');
    return a;
  }));
}

async function open(timing, write) {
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
  const denied = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);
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
    timing?.report(session, signal, null, error);
    messages.removeAttribute('aria-busy');
    status.textContent = 'Couldn’t refresh this topic.';
    get('retry').hidden = false;
  };
  // Navigation has its own request and recovery state. A topic can be
  // current and readable throughout a failed workspace projection.
  let workspace;
  const list = reloader(async () => {
    if (signal.aborted) return;
    retryTopics.disabled = true;
    try {
      const choices = await topics(api, bootstrap, workspace, signal);
      if (signal.aborted) return;
      links(choices, topicId);
      retryTopics.hidden = true;
      if (!topicId) status.textContent = choices.length ? 'Choose a topic.' : 'No topics available.';
    } catch (error) {
      if (signal.aborted) return;
      if (denied(error)) return expired();
      retryTopics.hidden = false;
    } finally {
      if (!signal.aborted) {
        retryTopics.disabled = false;
        if (!topicId) messages.removeAttribute('aria-busy');
      }
    }
  });
  retryTopics.addEventListener('click', list, { signal });
  if (!topicId) {
    reload = list;
    await list();
    return;
  }
  const place = readingPlace(messages, bootstrap, topicId, signal);
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  const paint = mountCards(messages, signal, session);
  const fold = mountFolds(messages, signal, session, topicId, place);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, place, host: messages, paint,
    failed: error => { if (denied(error)) expired(); } });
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
    const restore = !initial && holdReply(reply);
    if (initial) timing?.burstAnswered();
    // Set the actions' height before paging records the first visible line.
    // Adding New afterwards would look like a late header pushing it down.
    page.dataset.topic = topicId;
    if (initial) get('new-thread').hidden = Boolean(views.topic.archived || views.topic.replaced_by);
    currentMessages = views.messages;
    const thread = paging.update(views, opening, initial);
    get('current-thread').textContent = thread?.title ?? '';
    if (initial && thread?.messages.length) timing?.cardsShown(topicId);
    if (restore) restore();
    window[inspection] = () => workingSet(views, messages.querySelectorAll('.message-card').length);
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    workspace = views.topic.workspace_id;
    void list();
    // The journal and reader share this selection. Never borrow a public
    // target from a different thread when this one is read-only.
    if (thread) selection.id = publicTarget(thread, selection.id);
    if (!messageId) place.rememberReply(selection.id);
    const priorThread = thread?.id;
    const writer = mountWriting(reply, { ...session, topicId, editor: opening.editor, signal, refresh,
      // A reopened reply uses the current window. Never retain the first
      // history page in the writer after it has been replaced.
      messages: () => currentMessages, selection, commit: opening.commit }, {
      write, remember: place.remember,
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
    keepReply = writer.keep;
    writer.ready.then(() => timing?.report(session, signal, opening),
      error => timing?.report(session, signal, null, error));
  }
  const confirmed = () => {
    // A retry can confirm the same commit without another paint.
    if (signal.aborted || get('retry').hidden) return;
    get('retry').hidden = true;
    status.textContent = messages.childElementCount ? '' : 'No messages yet.';
  };
  reload = () => {
    if (!retryTopics.hidden) void list();
    return read().then(confirmed, failed);
  };
  await reload();
}

function refresh() {
  if (!life.signal.aborted) return reload?.();
}
async function navigate(href, { write = false, previous } = {}) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (keepReply && !await keepReply()) {
    // Back and Forward have already changed the address. Keep it paired
    // with the visible draft if the device could not retain the writing.
    if (step === navigation && !life.signal.aborted && location.href !== visitURL) {
      history.pushState(null, '', visitURL);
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
  if (href) history.pushState(null, '', href);
  void open(timing, write).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, expired, cover: hidden => { page.hidden = hidden || !get('load-error').hidden; },
}).then(result => {
  if (life.signal.aborted) return;
  session = result;
  const { signal } = life;
  page.addEventListener('click', event => {
    const link = event.target.closest('#outline a[data-topic-id], #messages a.message-link, #threads a[data-thread-id]');
    if (!link || event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (link.origin !== location.origin || link.pathname !== '/clew/' || link.target || link.hasAttribute('download')) return;
    event.preventDefault();
    void navigate(link.href);
  }, { signal });
  window.addEventListener('popstate', () => navigate(), { signal });
  get('retry').addEventListener('click', refresh, { signal });
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
