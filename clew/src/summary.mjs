import { checkedView } from '../../web/freshness.mjs';
import { reloader } from '../../web/live.mjs';

// The flat projection includes topics kept in closed folders, once each.
// Never open a topic (or advance its read mark) to populate this page.
export async function summaryData(read, id, { actor, limits }) {
  const args = { workspace_id: id }, limit = Math.min(40, limits.page_max);
  const { workspace } = await read('workspace', args);
  if (workspace?.id !== id || typeof workspace.title !== 'string') throw Error('Invalid outcome.');
  const rows = new Map();
  function add(row) {
    if (row?.workspace_id !== id || typeof row.id !== 'string' || !row.id || typeof row.title !== 'string' ||
        !Number.isSafeInteger(row.unread) || row.unread < 0) throw Error('Invalid topic.');
    rows.set(row.id, row);
  }
  async function collect(filter) {
    const seen = new Set();
    let cursor, groups;
    do {
      const page = await read('workspace_topics', { ...args, ...filter, limit, ...(cursor && { cursor }) });
      groups ??= page.groups;
      for (const row of page.items) add(row);
      cursor = page.next_cursor;
      if (cursor != null && (!page.items.length || !cursor || typeof cursor !== 'string' || seen.has(cursor)))
        throw Error('Invalid topic continuation.');
      seen.add(cursor);
    } while (cursor);
    return groups;
  }
  if (workspace.conversation_id) {
    const { conversation_topic: row } = await read('workspace_topics', { ...args, build: false, limit: 1 });
    if (row?.kind !== 'conversation' || row.id !== workspace.conversation_id) throw Error('Invalid conversation.');
    add(row);
  }
  const groups = await collect({});
  if (groups?.done) await collect({ done: true });
  const latest = [...rows.values()].sort((a, b) => b.latest_seq - a.latest_seq);
  const news = latest.filter(row => row.unread);
  const asks = latest.flatMap(row => (row.asks ?? [])
    .filter(ask => ask.actor_id === actor && ask.message_id && !ask.until_ms && !ask.checking)
    .map(ask => ({ row, ask }))).sort((a, b) => b.ask.since_ms - a.ask.since_ms);
  const shown = new Set(asks.map(({ ask }) => ask.message_id));
  const other = news.filter(row => row.unread > 1 || !shown.has(row.latest_message?.id));
  return { workspace, news, asks, other, latest: latest.filter(row => row.latest_message),
    unread: news.reduce((total, row) => total + row.unread, 0) };
}

// Use the same unread snapshot as the total. Count each topic once in
// each enclosing folder even when several aliases share an ancestor.
export function folderUnread(news, folders) {
  const counts = new Map();
  for (const row of news) {
    if (row.state === 'done') continue;
    const seen = new Set();
    for (let id of [row.home, ...row.aliases ?? []]) {
      while (folders.has(id) && !seen.has(id)) {
        seen.add(id);
        counts.set(id, (counts.get(id) ?? 0) + row.unread);
        id = folders.get(id).parent_id;
      }
    }
  }
  return counts;
}

const get = id => document.getElementById(id);
function node(tag, text) {
  const element = document.createElement(tag);
  if (text) element.textContent = text;
  return element;
}
function link(text, args, root = '/?') {
  const a = node('a', text);
  a.href = root + new URLSearchParams(args);
  return a;
}
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
function entry(row, ask) {
  const message = ask ?? row.latest_message;
  const id = ask?.message_id ?? message?.id;
  const a = link('', { topic: row.id, ...(id && { message: id }) }, '/clew/?');
  a.dataset.topic = row.id;
  const line = node('div'), stamp = ask ? ask.since_ms : message?.sent_ms;
  if (Number.isFinite(stamp)) {
    const time = node('time', clock.format(stamp));
    time.dateTime = new Date(stamp).toISOString();
    time.title = new Date(stamp).toLocaleString();
    line.append(time);
  }
  line.append(node('strong', row.kind === 'conversation' ? 'Conversation' : row.title));
  if (row.unread) line.append(node('small', row.unread + ' new'));
  const words = message?.removed ? 'Message removed' : message?.withheld ? 'Preview unavailable' :
    ask ? ask.excerpt : message?.opening;
  a.append(line, node('span', words || 'Open topic'));
  return a;
}
function paint({ workspace, news, asks, other, latest, unread }, summary, side) {
  const focused = document.activeElement;
  const previous = focused?.closest('#summary, #latest');
  const title = workspace.title;
  get('topic-title').textContent = title;
  document.title = title + ' · Clew';
  const count = node('p'), nav = node('nav');
  count.append(node('strong', unread + ' new'), ' in ' + news.length + (news.length === 1 ? ' topic' : ' topics'));
  nav.setAttribute('aria-label', 'Outcome');
  const here = node('strong', 'Summary');
  here.setAttribute('aria-current', 'page');
  nav.append(here, link('Team', { team: workspace.id }));
  const topic = workspace.conversation_id || latest[0]?.id;
  if (topic) nav.append(link('Knowledge', { topic, view: 'knowledge' }));
  nav.append(link('More', { workspace: workspace.id }));
  const fragment = document.createDocumentFragment();
  fragment.append(count, nav);
  if (asks.length) {
    fragment.append(node('h2', 'Asks you'));
    for (const { row, ask } of asks) fragment.append(entry(row, ask));
  }
  if (other.length || !news.length) fragment.append(node('h2', 'New since you looked'));
  for (const row of other) fragment.append(entry(row));
  if (!news.length) fragment.append(node('p', 'You’re all caught up.'));
  const heading = node('h2', 'Latest in ' + title);
  heading.id = 'latest-title';
  side.replaceChildren(heading, ...latest.slice(0, 20).map(row => entry(row)));
  summary.replaceChildren(fragment);
  summary.hidden = side.hidden = false;
  if (previous) {
    const links = [...previous.querySelectorAll('a')];
    (links.find(a => a.href === focused.href) ?? links.find(a => a.dataset.topic && a.dataset.topic === focused.dataset.topic))
      ?.focus({ preventScroll: true });
  }
}

export function mountSummary({ api, bootstrap }, id, signal, failed, setCounts, clearFailure) {
  const summary = get('summary'), side = get('latest');
  const read = async (name, args) => {
    const result = await api.view(name, args, { signal, readClass: 'background' });
    signal.throwIfAborted();
    return checkedView(result, bootstrap.instance_id);
  };
  const refresh = reloader(async () => {
    try {
      if (signal.aborted) return;
      const data = await summaryData(read, id, bootstrap);
      signal.throwIfAborted();
      paint(data, summary, side);
      setCounts(id, folders => folderUnread(data.news, folders));
      get('messages').removeAttribute('aria-busy');
      get('reader-status').textContent = '';
      clearFailure();
    } catch (error) { if (!signal.aborted) failed(error); }
  });
  const button = document.querySelector('#phone-nav [aria-controls=all-threads]');
  const dialog = node('dialog'), close = node('button', '‹ Back');
  dialog.id = 'summary-latest';
  dialog.setAttribute('aria-labelledby', 'latest-title');
  dialog.append(close);
  summary.after(dialog);
  button.setAttribute('aria-controls', dialog.id);
  button.addEventListener('click', () => {
    if (side.hidden) return;
    dialog.append(side);
    dialog.showModal();
    button.setAttribute('aria-expanded', 'true');
  }, { signal });
  close.addEventListener('click', () => dialog.close(), { signal });
  function restore() {
    get('thread-panel').append(side);
    button.setAttribute('aria-expanded', 'false');
  }
  dialog.addEventListener('close', restore, { signal });
  signal.addEventListener('abort', () => {
    setCounts(id, null);
    dialog.close();
    restore();
    dialog.remove();
    button.setAttribute('aria-controls', 'all-threads');
    summary.hidden = side.hidden = true;
    summary.replaceChildren();
    side.replaceChildren();
  }, { once: true });
  return refresh;
}
