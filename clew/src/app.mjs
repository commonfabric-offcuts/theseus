import { reloader } from '../../web/live.mjs';
import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
import { ClewOpening, observeVisibility } from './opening.mjs';
import { connect } from './session.mjs';
import { reader, topics, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { publicTarget } from './threads.mjs';
import { readingPlace } from './reading-place.mjs';
import { threadHistory } from './history.mjs';
import { mountCards } from './cards.mjs';
import { mountReply, holdReply, replyTarget } from './reply.mjs';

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
let forYouWriterRetired = Promise.resolve();
let forYou, forYouWorkspace, pauseReply, countsStarted = false, countsSequence = -1, addressed, countRead;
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
  let resume, mounted = false;
  function releaseWriter() {
    try { resume?.(); }
    finally { retired.resolve(); }
  }
  try {
    await previous;
    signal.throwIfAborted();
    if (item.topic_id === page.dataset.topic) resume = await pauseReply?.();
    signal.throwIfAborted();
    mounted = true;
    const keep = await mountReply(host, { ...session, topicId: item.topic_id, signal, selection,
      views: { messages: new Map([[target.id, target]]) }, refresh, published, close, beforeSubmit,
      retired: releaseWriter, commit: item.commit_seq, fieldId: 'for-you-writing-body' });
    signal.throwIfAborted();
    host.querySelector('textarea').focus();
    return keep;
  } catch (error) {
    if (!mounted) releaseWriter();
    throw error;
  }
}

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
  keepReply = forYou = pauseReply = null;
  forYouWorkspace = null;
  forYouButton.hidden = true;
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
    offerForYou(null, signal);
    return;
  }
  const place = readingPlace(messages, bootstrap, topicId, signal);
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  const paint = mountCards(messages, signal, session);
  const paging = threadHistory({ api, bootstrap, signal, topicId, messageId, place, host: messages, paint,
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
    workspace = views.topic.workspace_id;
    offerForYou(workspace, signal);
    void list();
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
    let mounted;
    function mountMain(restore, editor) {
      const controller = new AbortController();
      const writerSignal = AbortSignal.any([signal, controller.signal]);
      const retired = Promise.withResolvers();
      const ready = mountReply(reply, { ...session, topicId, editor, signal: writerSignal, refresh,
        views, selection, commit: opening.commit, retired: retired.resolve }).then(keep => {
        if (!writerSignal.aborted) keepReply = keep;
        if (!restore) timing?.report(session, signal, opening);
        return keep;
      }, error => {
        controller.abort();
        if (!restore) timing?.report(session, signal, null, error);
        if (signal.aborted) return;
        reply.dataset.journal = 'unavailable';
        reply.textContent = error.message || 'Couldn’t open the reply. Reload to try again.';
      });
      mounted = { controller, retired, ready };
    }
    pauseReply = async () => {
      const current = mounted, keep = await current.ready;
      if (!keep) return null;
      if (!await keep()) throw Error('Couldn’t keep your current reply.');
      signal.throwIfAborted();
      const target = keep.targetId;
      current.controller.abort();
      keepReply = null;
      await current.retired.promise;
      return () => {
        if (signal.aborted || mounted !== current) return;
        selection.id = target;
        mountMain(true);
      };
    };
    mountMain(false, opening.editor);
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
async function navigate(href) {
  const hasTopic = new URL(href ?? location.href).searchParams.get('topic');
  const timing = cold ?? (hasTopic ? new ClewOpening('switch', visibility) : null);
  cold = null;
  const step = ++navigation;
  if (keepReply && !await keepReply() || forYou && !await forYou.keep()) {
    // Back and Forward have already changed the address. Keep it paired
    // with the visible draft if the device could not retain the writing.
    if (step === navigation && !life.signal.aborted && location.href !== visitURL) {
      history.pushState(null, '', visitURL);
    }
    return;
  }
  if (life.signal.aborted || step !== navigation) return;
  if (href) history.pushState(null, '', href);
  void open(timing).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, expired, cover: hidden => {
    page.hidden = hidden || !get('load-error').hidden;
    if (hidden) forYou?.conceal();
    else forYou?.reveal();
  },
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
