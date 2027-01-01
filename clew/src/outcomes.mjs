import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { arrangeItems, orderOf } from '../../web/outline-order.mjs';
import { reloader } from '../../web/live.mjs';
import { folderCounts } from '../../web/outline-folders.mjs';

const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const get = id => document.getElementById(id);
export const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
export const waiting = row => row.wait_counts ? row.wait_counts.questions + row.wait_counts.to_accept :
  row.rail_badges?.asks ?? 0;

// The directory belongs to the signed-in session. Only the topic column
// changes when browsing other outcomes. Never send a draft along with it.
export function mountOutcomes({ api, bootstrap, live }, signal, choose, moved, expired, paintFolders) {
  const nav = get('outcomes'), people = get('people'), toggle = get('show-people');
  const retry = get('retry-outcomes'), name = get('outcome-name');
  const buttons = new Map();
  const totals = new Map();
  const limit = Math.min(50, bootstrap.limits.page_max);
  let rows, selected, stamp, controller, version = 0;
  let needList = false, needCounts = false, needPeople = false, members;
  let visible, needFolders = false;
  // Selection can precede the first level by several reads. Wait for that
  // level to paint, and don't schedule another read on every disclosure.
  function painted(id) {
    if (id === visible?.id) return;
    visible = null;
    if (!id) return;
    const visit = visible = { id, ready: false };
    afterPaint(window, () => {
      if (visit !== visible || signal.aborted) return;
      visit.ready = needFolders = true;
      void load();
    });
  }
  const begin = () => {
    if (!controller) controller = new AbortController();
    return controller.signal;
  };
  async function read(view, args) {
    const pending = begin();
    const result = await api.view(view, args, { signal: pending, readClass: 'background' });
    pending.throwIfAborted();
    return checkedView(result, bootstrap.instance_id);
  }
  function paint() {
    const keep = new Set(), focused = document.activeElement;
    let before = nav.firstChild;
    for (const row of rows ?? []) {
      keep.add(row.id);
      let button = buttons.get(row.id);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.dataset.outcome = row.id;
        button.append(document.createElement('span'), document.createElement('small'));
        buttons.set(row.id, button);
      }
      const number = waiting(row);
      text(button.firstChild, initials(row.title));
      text(button.lastChild, number > 0 ? String(number) : '');
      button.title = row.title;
      button.setAttribute('aria-label', [row.title, row.unread && row.unread + ' new',
        number && number + ' waiting for you'].filter(Boolean).join(', '));
      button.classList.toggle('fresh', row.unread > 0 || number > 0);
      button.setAttribute('aria-pressed', String(selected === row.id));
      if (button !== before) nav.insertBefore(button, before);
      before = button.nextSibling;
    }
    for (const [id, node] of buttons) if (!keep.has(id)) {
      node.remove();
      buttons.delete(id);
    }
    if (focused?.isConnected && nav.contains(focused) && document.activeElement !== focused)
      focused.focus({ preventScroll: true });
    const choice = rows?.find(row => row.id === selected);
    text(name.firstChild, choice?.title ?? '');
    if (choice) {
      name.href = '/clew/?' + new URLSearchParams({ outcome: choice.id });
      name.dataset.workspaceId = choice.id;
    } else {
      name.removeAttribute('href');
      delete name.dataset.workspaceId;
    }
    moved();
  }
  function showPeople() {
    const focused = document.activeElement;
    const entries = members.map(person => {
      const link = document.createElement('a');
      link.dataset.person = person.id;
      // A person without a direct conversation opens today's Person page.
      link.href = person.dm_topic_id ? '/clew/?' + new URLSearchParams({ topic: person.dm_topic_id }) :
        '/?' + new URLSearchParams({ person: person.id });
      link.append(document.createElement('span'), document.createElement('small'));
      text(link.firstChild, person.name);
      text(link.lastChild, person.asks_waiting ? String(person.asks_waiting) : '');
      link.classList.toggle('fresh', !!(person.new || person.asks_waiting));
      return link;
    });
    people.replaceChildren(...entries);
    if (!entries.length) people.textContent = 'No people to show.';
    if (focused?.dataset.person) entries.find(link => link.dataset.person === focused.dataset.person)?.focus({ preventScroll: true });
  }
  async function refreshCounts(target, all) {
    const updates = new Map();
    // Core rolls up every ID in a flagged request. Give the visible
    // outcome its own first batch, then count the others as before.
    const include = target && visible === target && rows.some(row => row.id === target.id);
    if (include) {
      const page = await read('workspace_counts', { workspace_ids: [target.id], folder_counts: true });
      if (page.items.length !== 1 || page.items[0].id !== target.id) throw Error('Invalid outcome counts.');
      updates.set(target.id, page.items[0]);
      const counts = folderCounts(page, target.id, bootstrap.instance_id);
      // An omitted outcome didn't fit. Only an explicit empty map clears it.
      if (visible === target && counts) {
        totals.delete(target.id);
        totals.set(target.id, counts);
        if (totals.size > 4) totals.delete(totals.keys().next().value);
        paintFolders();
      }
    }
    if (!all) return;
    const rest = rows.map(row => row.id).filter(id => !updates.has(id));
    for (let i = 0; i < rest.length; i += limit) {
      const ids = rest.slice(i, i + limit);
      const page = await read('workspace_counts', { workspace_ids: ids });
      if (page.items.length !== ids.length || page.items.some(row => !ids.includes(row.id)))
        throw Error('Invalid outcome counts.');
      for (const row of page.items) updates.set(row.id, row);
    }
    rows = rows.map(row => ({ ...row, ...updates.get(row.id) }));
    paint();
  }
  const load = reloader(async () => {
    const current = version;
    const full = !rows || needList;
    const badges = needCounts;
    const target = visible?.ready ? visible : null;
    const folders = badges || needFolders || full ? target : null;
    needList = needCounts = needFolders = false;
    try {
      if (full) {
        const items = [], seen = new Set();
        const observed = live?.outcomes;
        let cursor, order;
        do {
          const page = await read('workspaces', { limit, ...(cursor && { cursor }) });
          order = orderOf(page)?.ids;
          for (const item of page.items) {
            if (!item?.id || typeof item.title !== 'string' || seen.has(item.id)) throw Error('Invalid outcome.');
            seen.add(item.id);
            items.push(item);
          }
          const next = page.next_cursor;
          if (next != null && (!page.items.length || typeof next !== 'string' || !next || next === cursor))
            throw Error('Invalid outcome continuation.');
          cursor = next;
        } while (cursor);
        if (current !== version) return;
        rows = arrangeItems(items, order);
        for (const id of totals.keys()) if (!seen.has(id)) totals.delete(id);
        stamp = observed;
        paint();
      }
      if (folders || badges && !full) await refreshCounts(folders, badges && !full);
      if (current !== version) return;
      if (!people.hidden && (!members || needPeople)) {
        needPeople = false;
        const page = await read('people', {});
        if (current !== version) return;
        members = page.items;
        showPeople();
      }
      retry.hidden = true;
    } catch (error) {
      if (current !== version || signal.aborted || expired(error)) return;
      needFolders ||= !!folders && visible === target;
      needList ||= full;
      needCounts ||= badges;
      needPeople ||= !people.hidden;
      retry.hidden = false;
    }
  });
  function select(id) {
    if (id === selected) return;
    selected = id;
    paint();
    buttons.get(id)?.scrollIntoView({ block: 'nearest' });
  }
  nav.addEventListener('click', event => {
    const button = event.target.closest('[data-outcome]');
    if (!button) return;
    select(button.dataset.outcome);
    choose(selected);
  }, { signal });
  toggle.hidden = bootstrap.actor_kind !== 'human';
  toggle.addEventListener('click', () => {
    people.hidden = !people.hidden;
    toggle.setAttribute('aria-expanded', String(!people.hidden));
    if (!people.hidden) void load();
  }, { signal });
  retry.addEventListener('click', load, { signal });
  function clear() {
    version++;
    visible = null;
    needFolders = false;
    totals.clear();
    controller?.abort();
    controller = rows = members = selected = stamp = null;
    needList = needCounts = needPeople = false;
    retry.hidden = people.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    people.replaceChildren();
    paint();
  }
  signal.addEventListener('abort', clear, { once: true });
  return {
    clear, select, painted,
    counts: id => totals.get(id),
    async first() { await load(); return rows?.[0]; },
    async lookup(id) {
      if (!rows || needList) await load();
      return rows?.find(row => row.id === id);
    },
    changed(keys) {
      const kinds = new Set(keys.map(key => key.resource_kind));
      needList ||= ['outcome_order', 'workspace', 'participation'].some(k => kinds.has(k)) ||
        stamp != null && stamp !== live?.outcomes;
      needCounts ||= ['topic', 'delivery', 'waiting', 'mark', 'whisper', 'acts', 'pipeline',
        'dossier_move', 'checks', 'outcome_color'].some(k => kinds.has(k));
      needFolders ||= visible?.ready && kinds.has('folder');
      needPeople ||= kinds.has('actors') || kinds.has('color') || needCounts && !keys.some(k => k.plain_agent_post);
      if (!rows || needList || needCounts || needFolders || needPeople && !people.hidden) void load();
    },
  };
}
