import { reloader } from '../../web/live.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { connect } from './session.mjs';
import { reader, topics, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { mountCards } from './cards.mjs';
import { mountReply } from './reply.mjs';

const get = id => document.getElementById(id);
const page = get('clew'), rail = get('outline'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const retryTopics = get('retry-topics');
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
let visit, session, reload;

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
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

async function open(timing) {
  if (life.signal.aborted) return;
  leave();
  const { api, bootstrap } = session;
  visit = new AbortController();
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
  const paint = mountCards(messages);
  const read = reader({ api, bootstrap, live: session.live, topicId, messageId, signal, changed({ views, opening, initial }) {
    title.textContent = views.topic.title;
    document.title = views.topic.title + ' · Clew';
    if (initial) timing?.burstAnswered();
    paint(views, initial && messageId);
    if (initial && views.messages.size) timing?.cardsShown(topicId);
    window[inspection] = () => workingSet(views, messages.childElementCount);
    page.dataset.topic = topicId;
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    workspace = views.topic.workspace_id;
    void list();
    void mountReply(reply, { ...session, topicId, editor: opening.editor, signal, refresh }).then(() => {
      timing?.report(session, signal, opening);
    }, error => {
      if (!signal.aborted) reply.dataset.journal = 'unavailable';
      timing?.report(session, signal, null, error);
    });
  } });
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
function navigate(href) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  if (href) history.pushState(null, '', href);
  void open(timing).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, expired, cover: hidden => { page.hidden = hidden || !get('load-error').hidden; },
}).then(result => {
  if (life.signal.aborted) return;
  session = result;
  const { signal } = life;
  rail.addEventListener('click', event => {
    const link = event.target.closest('a[data-topic-id]');
    if (!link || event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    navigate(link.href);
  }, { signal });
  window.addEventListener('popstate', () => navigate(), { signal });
  get('retry').addEventListener('click', refresh, { signal });
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
