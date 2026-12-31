import { afterPaint } from '../../web/after-paint.mjs';
import { mountOutline } from './outline.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { connect } from './session.mjs';
import { reader, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { publicTarget } from './threads.mjs';
import { readingPlace } from './reading-place.mjs';
import { threadHistory } from './history.mjs';
import { mountFolds } from './folds.mjs';
import { mountCards } from './cards.mjs';
import { mountReply, holdReply, replyTarget } from './reply.mjs';

const get = id => document.getElementById(id);
const page = get('clew'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const denied = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
let visit, session, outline, reload, keepReply, visitURL, navigation = 0;

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
  keepReply = null;
  reload = null;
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
async function open(timing) {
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
    timing?.report(session, signal, null, error);
    messages.removeAttribute('aria-busy');
    status.textContent = 'Couldn’t refresh this topic.';
    get('retry').hidden = false;
  };
  if (!topicId) return;
  const place = readingPlace(messages, bootstrap, topicId, signal);
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  const paint = mountCards(messages, signal, session);
  const fold = mountFolds(messages, signal, session, topicId, place);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, place, host: messages, paint,
    failed: error => { if (denied(error)) expired(); } });
  const read = reader({ prepare: paging.prepare, api, bootstrap, live: session.live, topicId, messageId, selection, signal, changed({ views, opening, initial }) {
    title.textContent = views.topic.title;
    document.title = views.topic.title + ' · Clew';
    const restore = !initial && holdReply(reply);
    if (initial) timing?.burstAnswered();
    const thread = paging.update(views, opening, initial);
    if (initial && thread?.messages.length) timing?.cardsShown(topicId);
    if (restore) restore();
    window[inspection] = () => workingSet(views, messages.querySelectorAll('.message-card').length);
    page.dataset.topic = topicId;
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    // List reads must not compete with the first message. A rapid Back
    // or another visit can retire this run before its first painted frame.
    const cancel = afterPaint(window, () => {
      if (!signal.aborted) outline.show(views.topic.workspace_id);
    });
    signal.addEventListener('abort', cancel, { once: true });
    // The journal and reader share this selection. Never borrow a public
    // target from a different thread when this one is read-only.
    if (thread) selection.id = publicTarget(thread, selection.id);
    if (views.messages.size && !selection.id) {
      reply.dataset.journal = 'read-only';
      reply.textContent = 'No public message to reply to in this thread.';
      timing?.report(session, signal, opening);
      return;
    }
    if (!messageId) place.rememberReply(selection.id);
    void mountReply(reply, { ...session, topicId, editor: opening.editor, signal, refresh,
      views, selection, commit: opening.commit }).then(keep => {
      if (!signal.aborted) keepReply = keep;
      timing?.report(session, signal, opening);
    }, error => {
      timing?.report(session, signal, null, error);
      if (signal.aborted) return;
      reply.dataset.journal = 'unavailable';
      reply.textContent = error.message || 'Couldn’t open the reply. Reload to try again.';
    });
  } });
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
async function navigate(href) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (keepReply && !await keepReply()) {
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
  if (href && new URL(href).pathname === '/') return location.assign(href);
  if (href) history.pushState(null, '', href);
  void open(timing).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, reading: () => outline?.refresh(), expired, cover: hidden => { page.hidden = hidden || !get('load-error').hidden; },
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
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
