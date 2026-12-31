import { overview } from './thread-overview.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { calendarHeadings } from '../../web/dossier-calendar.mjs';
import { watchDays } from '../../web/times.mjs';

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const sections = ['Done', 'Archived', 'Trash'];

export function shelfTotals(counts) {
  // Core's archived count includes the Done fold.
  const { done = 0, archived = 0, trashed = 0 } = counts ?? {};
  return { Done: done, Archived: Math.max(0, archived - done), Trash: trashed };
}

export function byDay(threads, now) {
  const heading = calendarHeadings(now), days = new Map();
  for (const row of threads) {
    const { group, showTime, ms } = heading(row.ms);
    if (!days.has(group)) days.set(group, { group, ms: ms ?? -1, items: [] });
    // Rank day headings by time. Within a day keep the reader's order,
    // including when a reply arrives in a thread lower down the list.
    days.get(group).items.push({ ...row, date: showTime || ms == null ? '' : date.format(ms) });
  }
  return [...days.values()].sort((a, b) => b.ms - a.ms);
}

export async function listPage(read, topic, group, cursor, preview) {
  const open = group === 'Open', trash = group === 'Trash';
  const name = open ? 'topic_dossiers' : trash ? 'dossier_trash' : 'dossier_archive';
  const answer = await read(name, { topic_id: topic, limit: 24,
    ...(!open && !trash && { fold: group.toLowerCase() }), ...(cursor != null && { cursor }) });
  const next = answer.next_cursor;
  if (answer.topic_id !== topic || !Array.isArray(answer.items) || (!open && answer.items.length > 24) ||
      next != null && (JSON.stringify(next) === JSON.stringify(cursor) ||
        (trash ? !Number.isSafeInteger(next) || next < 1 : !Array.isArray(next))))
    throw Error('Could not confirm the thread list.');
  if (open) {
    if (!Array.isArray(answer.dossiers) || answer.dossiers.length > 24 || next != null && !answer.dossiers.length ||
        answer.items.some(item => item.topic_id !== topic))
      throw Error('Unexpected thread page.');
    return { rows: preview(answer), next };
  }
  const rows = answer.items.map(item => {
    const id = item.message_id;
    if (!id || typeof id !== 'string' || !trash && !!item.aside_done !== (group === 'Done'))
      throw Error('Unexpected thread.');
    const title = item.withheld || item.removal ? 'Thread' : item.title || item.name || item.excerpt || 'Thread';
    return { id, title, ms: item.activity_ms, count: item.unread ?? 0 };
  });
  // The two archived projections have no timestamp. Resolve the visible
  // roots in a single bounded read on expansion and retain only the dates.
  const ids = answer.items.filter(item => !item.withheld && !item.removal && !item.activity_ms)
    .map(item => item.message_id);
  if (ids.length) {
    const page = await read('topic_messages', { topic_id: topic, message_ids: ids });
    if (page.topic_id != null && page.topic_id !== topic ||
        page.items.some(item => !ids.includes(item.id) || item.topic_id != null && item.topic_id !== topic)) throw Error('Unexpected root.');
    const times = new Map(page.items.map(item => [item.id, item.sent_ms]));
    for (const row of rows) row.ms ??= times.get(row.id);
  }
  return { rows, next };
}

// Additional lists belong to one visit. An arrival can replace the opening
// while a fold is loading. Never append a page to a different snapshot.
export function threadList(doc, signal, session, preview) {
  const full = doc.getElementById('all-threads'), days = doc.getElementById('day-list');
  const past = doc.getElementById('past-list');
  const sync = overview(doc, signal, paint);
  const page = doc.getElementById('clew');
  const nav = doc.getElementById('threads'), current = doc.getElementById('current-thread');
  const opened = new Map(), pages = new Map(), nodes = new Map();
  let views, items, active, counts, more;
  function element(key, tag) {
    if (!nodes.has(key)) nodes.set(key, doc.createElement(tag));
    return nodes.get(key);
  }
  function link(row, key, wide = false) {
    // While composing a new thread the previous selection is a normal link.
    const away = session.away?.(views.topic.id, row.id);
    const selected = !away && row.id === active && !page.hasAttribute('data-new-thread');
    const node = selected && key === 'Open' && !wide ? current : element((wide ? 'full:' : '') + key + ':' + row.id, 'a');
    if (node !== current) {
      node.dataset.threadId = row.id;
      node.setAttribute('aria-keyshortcuts', 'Shift+F10');
      node.href = '/clew/?' + new URLSearchParams({ topic: views.topic.id, message: row.id });
    }
    if (!node.firstChild) node.append(doc.createElement('span'), doc.createElement('small'), doc.createElement('strong'));
    text(node.firstChild, row.title);
    let when = row.date || row.time || '';
    if (!when && Number.isSafeInteger(row.ms)) {
      const { group, showTime } = calendarHeadings(Date.now())(row.ms);
      when = !showTime ? date.format(row.ms) : group === 'Today' ? clock.format(row.ms) : group;
    }
    node.toggleAttribute('data-away', Boolean(away));
    text(node.children[1], away ? 'in its own window' : when);
    node.children[2].classList.toggle('ask', Boolean(row.waiting));
    text(node.children[2], row.waiting ? 'Ask' : row.arrivals || (row.count ? row.count + ' new' : ''));
    if (wide) {
      if (row.count && row.preview) {
        if (!node.children[3]) node.append(doc.createElement('p'));
        text(node.children[3], row.preview);
      } else node.children[3]?.remove();
      if (selected) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    node.classList.toggle('fresh', row.count > 0);
    node.title = row.title;
    return node;
  }
  function heading(label, count, expanded, wide = false) {
    const button = element((wide ? 'full-heading:' : 'heading:') + label, 'button');
    if (!button.firstChild) {
      button.type = 'button';
      button.className = 'rail-heading';
      button.dataset.group = label;
      button.append(doc.createTextNode(label), doc.createElement('small'));
    }
    text(button.lastChild, String(count));
    button.setAttribute('aria-expanded', String(expanded));
    return button;
  }
  function pager(group, wide = false) {
    const button = element((wide ? 'full-more:' : 'more:') + group, 'button');
    button.type = 'button';
    button.className = 'rail-more';
    button.dataset.more = group;
    const page = pages.get(group);
    button.disabled = !!page?.loading;
    text(button, page?.error ? 'Couldn’t load threads. Retry' : page?.loading ? 'Loading…' : 'More threads');
    return button;
  }
  function paint() {
    if (!views || signal.aborted) return;
    const visible = [], center = [], shelves = [], expanded = pages.get('Open');
    const all = new Map((expanded?.opening ?? items).map(item => [item.id, item]));
    for (const row of expanded?.rows ?? []) {
      const old = all.get(row.id);
      if (!old) all.set(row.id, row);
      else all.set(row.id, { ...old, count: row.count, arrivals: '' });
    }
    if (!full.hidden) {
      text(doc.getElementById('overview-title'), views.topic.title);
      text(doc.getElementById('overview-path'), doc.getElementById('topic-path').textContent);
      const total = Math.max(counts?.open ?? 0, all.size);
      text(doc.getElementById('thread-total'), total + (total === 1 ? ' thread' : ' threads'));
    }
    for (const { group, items: rows } of byDay(all.values(), Date.now())) {
      const show = opened.get(group) ?? (group === 'Today' || group === 'Yesterday' || rows.some(row => row.id === active));
      visible.push(heading(group, rows.length, show));
      if (show) for (const row of rows) visible.push(link(row, 'Open'));
      if (!full.hidden) {
        const day = element('day:' + group, 'h4');
        text(day, group);
        center.push(day);
        for (const row of rows) center.push(link(row, 'Open', true));
      }
    }
    if (expanded ? expanded.next != null || expanded.loading || expanded.error : more) {
      visible.push(pager('Open'));
      if (!full.hidden) center.push(pager('Open', true));
    }
    const totals = shelfTotals(counts);
    let first = true;
    for (const group of sections) {
      if (!totals[group]) continue;
      const show = !!opened.get(group);
      const button = heading(group, totals[group], show);
      button.classList.toggle('first-past', first);
      first = false;
      visible.push(button);
      if (!full.hidden) shelves.push(heading(group, totals[group], show, true));
      if (!show) continue;
      const page = pages.get(group);
      for (const row of page?.rows ?? []) {
        visible.push(link(row, group));
        if (!full.hidden) shelves.push(link(row, group, true));
      }
      if (page?.next != null || page?.loading || page?.error) {
        visible.push(pager(group));
        if (!full.hidden) shelves.push(pager(group, true));
      }
    }
    reconcile(nav, visible);
    if (!full.hidden) {
      reconcile(days, center);
      reconcile(past, shelves);
    }
    // A long visit can see many more rows than are still in the feed.
    for (const [key, node] of nodes) if (!node.parentNode) nodes.delete(key);
  }
  function reconcile(nav, visible) {
    // Keep focused controls and the selected line's measurement node stable.
    const keep = new Set(visible), focus = doc.activeElement;
    for (const node of [...nav.children]) if (!keep.has(node)) node.remove();
    let before = nav.firstElementChild;
    for (const node of visible) {
      if (before !== node) nav.insertBefore(node, before);
      before = node.nextElementSibling;
    }
    if (focus?.isConnected && nav.contains(focus) && focus !== doc.activeElement) focus.focus({ preventScroll: true });
  }
  // A refresh starts from the new cursor, but keeps the entire visible
  // snapshot until all previously requested pages can be swapped together.
  // In particular, a focused row may cross the first page boundary.
  async function load(group, refresh = false, opening) {
    const last = pages.get(group);
    if (last?.loading && !refresh) return;
    const replace = refresh || last?.replace;
    const depth = last?.depth ?? 0;
    const page = { rows: last?.rows ?? [], next: last?.next, loading: true, depth,
      replace, opening: last?.opening ?? opening };
    pages.set(group, page);
    if (!refresh) paint();
    try {
      const read = async (name, args) => checkedView(await session.api.view(name, args,
        { signal, readClass: 'background' }), session.bootstrap.instance_id);
      const rows = replace ? [] : [...page.rows];
      let next = !replace && page.next != null ? page.next : group === 'Open' ? views.threadCursor : null;
      let loaded = replace ? 0 : depth;
      do {
        const result = await listPage(read, views.topic.id, group, next, data => preview(data, session.bootstrap.actor));
        if (signal.aborted || pages.get(group) !== page) return;
        rows.push(...result.rows);
        next = result.next;
        loaded++;
      } while (next != null && loaded < depth);
      pages.set(group, { rows, next, depth: loaded });
    } catch {
      if (signal.aborted || pages.get(group) !== page) return;
      page.error = true;
      page.loading = false;
    }
    paint();
  }
  function toggle(event) {
    const button = event.target.closest('button');
    if (!button) return;
    const { group, more } = button.dataset;
    if (more) return void load(more);
    const show = button.getAttribute('aria-expanded') !== 'true';
    opened.set(group, show);
    if (show && sections.includes(group) && !pages.has(group)) void load(group);
    else paint();
  }
  full.addEventListener('toggle', () => {
    if (full.hidden) for (const [key, node] of nodes) if (!node.parentNode) nodes.delete(key);
  }, { signal });
  for (const host of [nav, days, past]) host.addEventListener('click', toggle, { signal });
  doc.addEventListener('clew-windows', paint, { signal });
  const composing = new MutationObserver(paint);
  composing.observe(page, { attributes: true, attributeFilter: ['data-new-thread'] });
  const stop = watchDays({ doc, win: doc.defaultView, repaint: paint });
  signal.addEventListener('abort', () => {
    composing.disconnect();
    stop();
    nav.replaceChildren();
    nav.before(current);
    current.replaceChildren();
    current.removeAttribute('title');
  }, { once: true });
  return (next, rows, id) => {
    const changed = views !== next, previous = items;
    views = next;
    active = id;
    items = rows;
    counts = views.threadCounts;
    more = views.threadCursor != null;
    sync(active);
    if (changed) {
      const totals = shelfTotals(counts);
      for (const group of pages.keys()) {
        if (group === 'Open' ? more : opened.get(group) && totals[group])
          void load(group, true, group === 'Open' ? previous : undefined);
        else pages.delete(group);
      }
    }
    paint();
    // The selected row and the divider describe the same open visit.
    // A count can arrive after paint, without a new list or a new card.
    const row = rows.find(item => item.id === id);
    return count => {
      if (rows !== items || !row || row.waiting) return;
      row.arrivals = count + ' new';
      if (current.parentNode && !page.hasAttribute('data-new-thread')) text(current.children[2], row.arrivals);
    };
  };
}
