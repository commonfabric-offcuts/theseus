import { reloader, refreshesContent } from '../../web/live.mjs';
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
import { mountReply, holdReply, replyTarget } from './reply.mjs';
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
const page = get('clew'), rail = get('outline'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const retryTopics = get('retry-topics');
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
const visibility = observeVisibility(document, window, life.signal);
let cold = new URLSearchParams(location.search).get('topic') ? new ClewOpening('cold', visibility) : null;
history.scrollRestoration = 'manual';
let visit, session, reload, keepReply, visitURL, place, navigation = 0;
const searchButton = get('clew-search');
let search, searchOpener;

function closeSearch() {
  search?.close(false);
  search = null;
  searchButton.removeAttribute('aria-busy');
}

function searchOrigin(opener = document.activeElement) {
  if (!opener || opener === document.body) opener = searchButton;
  return { opener, selection: [opener.selectionStart, opener.selectionEnd, opener.selectionDirection],
    scroll: { top: window.scrollY, left: window.scrollX, behavior: 'instant' } };
}

function requestSearch(origin = searchOrigin()) {
  if (search || life.signal.aborted || page.hidden || searchButton.hidden ||
      document.querySelector('dialog[open]')) return;
  const pending = { close: closeSearchPending, enter: false };
  function closeSearchPending() {
    if (search === pending) {
      search = null;
      searchButton.removeAttribute('aria-busy');
    }
  }
  searchButton.setAttribute('aria-busy', 'true');
  search = pending;
  import('./search.mjs').then(async module => {
    if (search !== pending) return;
    await module.loadSearchStyle(document);
    if (search !== pending) return;
    if (page.hidden || life.signal.aborted) return closeSearchPending();
    search = module.openSearch({
      page, ...origin, session, enter: pending.enter, inlineWords, refreshesContent,
      readWords: source => shownWords(parseBlocks(source)),
      workspace: page.dataset.workspace,
      currentTopic: topic => topic === page.dataset.topic || [...rail.children].some(link => link.dataset.topicId === topic),
      open({ topic, message }) {
        place?.remember();
        const href = '/clew/?' + new URLSearchParams({ topic, ...(message && { message }) });
        void navigate(new URL(href, location.href).href, message);
      },
      closed() { search = null; },
    });
    searchButton.removeAttribute('aria-busy');
  }).catch(() => {
    if (search !== pending) return;
    closeSearchPending();
    status.textContent = "Some results couldn't load";
    searchButton.focus({ preventScroll: true });
  });
}

function leave() {
  closeSearch();
  place = null;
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
  delete page.dataset.workspace;
  delete reply.dataset.journal;
  messages.replaceChildren();
  reply.replaceChildren();
  title.textContent = document.title = 'Clew';
}

function unavailable() {
  leave();
  rail.replaceChildren();
  page.hidden = true;
  searchButton.hidden = true;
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

async function open(timing, searchTarget) {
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
    searchButton.hidden = false;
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
      if (choices.length) page.dataset.workspace = choices[0].workspace_id;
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
  place = readingPlace(messages, bootstrap, topicId, signal);
  const selection = replyTarget(bootstrap, topicId, messageId || place.replyId);
  const paint = mountCards(messages, signal, session);
  const fold = mountFolds(messages, signal, session, topicId, place, searchTarget);
  const paging = threadHistory({ fold, api, bootstrap, signal, topicId, messageId, place, host: messages, paint,
    failed: error => { if (denied(error)) expired(); } });
  const read = reader({ prepare: paging.prepare, api, bootstrap, live: session.live, topicId, messageId, selection, signal, changed({ views, opening, initial }) {
    title.textContent = views.topic.title;
    document.title = views.topic.title + ' · Clew';
    const restore = !initial && holdReply(reply);
    if (initial) timing?.burstAnswered();
    const thread = paging.update(views, opening, initial);
    if (initial && searchTarget) {
      messages.querySelector('[data-id="' + CSS.escape(searchTarget) + '"]')?.classList.add('lit');
    }
    if (initial && thread?.messages.length) timing?.cardsShown(topicId);
    if (restore) restore();
    window[inspection] = () => workingSet(views, messages.querySelectorAll('.message-card').length);
    page.dataset.topic = topicId;
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    workspace = views.topic.workspace_id;
    page.dataset.workspace = workspace;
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
  reload = () => {
    if (!retryTopics.hidden) void list();
    return read().then(confirmed, failed);
  };
  await reload();
}

function refresh() {
  if (!life.signal.aborted) return reload?.();
}
async function navigate(href, searchTarget) {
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
  if (href) history.pushState(null, '', href);
  void open(timing, searchTarget).catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ timing: cold, token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, expired, cover: hidden => {
    page.hidden = hidden || !get('load-error').hidden;
    if (search?.conceal) search.conceal(page.hidden);
    else if (page.hidden) closeSearch();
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
  searchButton.hidden = false;
  searchButton.addEventListener('pointerdown', event => {
    const focused = document.activeElement;
    searchOpener = typingField(focused) ? searchOrigin(focused) : null;
    if (event.pointerType === 'mouse' && searchOpener) event.preventDefault();
  }, { signal });
  searchButton.addEventListener('pointercancel', () => { searchOpener = null; }, { signal });
  searchButton.addEventListener('click', event => {
    const origin = event.detail && searchOpener?.opener.isConnected ? searchOpener : undefined;
    searchOpener = null;
    requestSearch(origin);
  }, { signal });
  window.addEventListener('keydown', event => {
    if (event.isComposing || event.defaultPrevented || event.keyCode === 229) return;
    const { key, code, altKey, metaKey, ctrlKey } = event;
    if (commandLetter({ key, code, altKey, metaKey, ctrlKey }, 'k', onMac()) &&
        (search || event.shiftKey || !typingField(event.target)) && !page.hidden &&
        (search || !document.querySelector('dialog[open]'))) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (search?.focus) search.focus();
      else requestSearch();
    } else if (search && !search.focus && (key === 'Enter' || key === 'Escape') &&
        !altKey && !metaKey && !ctrlKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (key === 'Enter') search.enter = true;
      else closeSearch();
    }
  }, { signal, capture: true });
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
