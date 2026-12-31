import { reloader } from '../../web/live.mjs';
import { readFailure } from '../../web/freshness.mjs';
import { connect } from './session.mjs';
import { reader, topics, workingSet } from './reader.mjs';
import { leaveFormattedText } from './format-visit.mjs';
import { mountCards } from './cards.mjs';
import { mountReply } from './reply.mjs';

const get = id => document.getElementById(id);
const page = get('clew'), rail = get('outline'), messages = get('messages'), reply = get('reply');
const status = get('reader-status'), title = get('topic-title');
const inspection = Symbol.for('theseus.topicWorkingSet');
const life = new AbortController();
let visit, session, reload;

function leave() {
  if (visit) leaveFormattedText();
  visit?.abort();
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

function expired() {
  if (life.signal.aborted) return;
  life.abort();
  leave();
  rail.replaceChildren();
  page.hidden = true;
  get('load-error').hidden = false;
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

async function open() {
  if (life.signal.aborted) return;
  leave();
  const { api, bootstrap } = session;
  visit = new AbortController();
  const { signal } = visit;
  const query = new URLSearchParams(location.search);
  const topicId = query.get('topic'), messageId = query.get('message');
  messages.setAttribute('aria-busy', 'true');
  status.textContent = '';
  const denied = error => ['authority', 'forbidden', 'reconnect'].includes(readFailure(error).kind);
  const failed = error => {
    if (signal.aborted) return;
    if (denied(error)) return expired();
    messages.removeAttribute('aria-busy');
    status.textContent = 'Couldn’t refresh this topic.';
    get('retry').hidden = false;
  };
  if (!topicId) {
    const choose = reloader(async () => {
      const choices = await topics(api, bootstrap, null, signal);
      if (signal.aborted) return;
      links(choices);
      get('retry').hidden = true;
      status.textContent = choices.length ? 'Choose a topic.' : 'No topics available.';
      messages.removeAttribute('aria-busy');
    });
    reload = () => choose().catch(failed);
    await reload();
    return;
  }
  const paint = mountCards(messages);
  const read = reader({ api, bootstrap, topicId, messageId, signal, changed({ views, opening, initial }) {
    title.textContent = views.topic.title;
    document.title = views.topic.title + ' · Clew';
    paint(views, initial && messageId);
    window[inspection] = () => workingSet(views, messages.childElementCount);
    page.dataset.topic = topicId;
    messages.removeAttribute('aria-busy');
    status.textContent = views.messages.size ? '' : 'No messages yet.';
    get('retry').hidden = true;
    if (!initial) return;
    void topics(api, bootstrap, views.topic.workspace_id, signal).then(items => {
      if (!signal.aborted) links(items, topicId);
    }).catch(error => { if (!signal.aborted && denied(error)) expired(); });
    void mountReply(reply, { ...session, topicId, editor: opening.editor, signal, refresh }).catch(() => {
      if (!signal.aborted) reply.dataset.journal = 'unavailable';
    });
  } });
  reload = () => read().then(() => {
    // A retry can confirm the same commit without another paint.
    if (signal.aborted || get('retry').hidden) return;
    get('retry').hidden = true;
    status.textContent = messages.childElementCount ? '' : 'No messages yet.';
  }, failed);
  await reload();
}

function refresh() {
  if (!life.signal.aborted) return reload?.();
}
function navigate() {
  void open().catch(error => { if (error?.name !== 'AbortError') expired(); });
}

window.addEventListener('pagehide', expired, { once: true });
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
connect({ token: document.querySelector('meta[name="aim-next-session"]').content,
  signal: life.signal, refresh, expired, cover: hidden => { page.hidden = hidden; },
}).then(result => {
  if (life.signal.aborted) return;
  session = result;
  const { signal } = life;
  rail.addEventListener('click', event => {
    const link = event.target.closest('a[data-topic-id]');
    if (!link || event.defaultPrevented || event.button || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    history.pushState(null, '', link.href);
    navigate();
  }, { signal });
  window.addEventListener('popstate', navigate, { signal });
  get('retry').addEventListener('click', refresh, { signal });
  page.dataset.ready = 'true';
  navigate();
}).catch(expired);
