import { checkedView } from '../../web/freshness.mjs';
import { arrangeItems, orderOf } from '../../web/outline-order.mjs';
import { reloader } from '../../web/live.mjs';

const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const get = id => document.getElementById(id);
export const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
// For you keeps only Asks nobody took over on an unfollowed outcome.
export const waiting = row => row.uncovered_waiting ?? (row.wait_counts ?
  row.wait_counts.questions + row.wait_counts.to_accept : row.rail_badges?.asks ?? 0);

// The directory belongs to the signed-in session. Only the topic column
// changes when browsing other outcomes. Never send a draft along with it.
export function mountOutcomes({ api, bootstrap, live, openingReadOptions, openingRetries }, signal, choose, moved, expired) {
  const nav = get('outcomes'), people = get('people'), toggle = get('show-people');
  const retry = get('retry-outcomes'), name = get('outcome-name');
  const buttons = new Map();
  const limit = Math.min(50, bootstrap.limits.page_max);
  let panelCounts, railChanged, countVersion = 0;
  let rows, selected, stamp, controller, opening, firstPass, firstFailure, version = 0;
  let needList = false, needCounts = false, needPeople = false, members;
  const begin = () => {
    if (!controller) {
      controller = new AbortController();
      opening = openingRetries?.(controller.signal, status => {
        retry.hidden = !status;
        text(retry, status === 'offline' ? 'You’re offline. Retry directory' :
          'Still trying to open the directory… Retry');
      });
    }
    return controller.signal;
  };
  async function read(view, args, pending) {
    pending.throwIfAborted();
    const result = await api.view(view, args, { signal: pending, readClass: 'background',
      ...(view === 'workspaces' && !rows && openingReadOptions) });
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
      // A complete snapshot also covers outcomes whose names arrived late.
      const number = panelCounts?.counts.get(row.id) ?? (panelCounts?.complete ? 0 : waiting(row));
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
  async function directoryPage(pending) {
    const items = [], seen = new Set();
    const observed = live?.outcomes;
    let cursor, order;
    do {
      const page = await read('workspaces', { limit, ...(cursor && { cursor }) }, pending);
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
    return { items, order, observed };
  }
  const load = reloader(async () => {
    if (signal.aborted || !rows && firstFailure && opening) return;
    const current = version, prior = countVersion;
    const full = !rows || needList;
    const badges = needCounts;
    needList = needCounts = false;
    let pass;
    const pending = begin();
    try {
      if (full) {
        if (!rows && opening) pass = firstPass = Promise.withResolvers();
        const { items, order, observed } = pass ? await opening.read(async () => {
          try {
            return await directoryPage(pending);
          } catch (error) {
            // A named outcome can open from its own view during directory backoff.
            pass.resolve();
            throw error;
          }
        }) : await directoryPage(pending);
        if (current !== version) return;
        if (prior === countVersion) panelCounts = null;
        firstFailure = null;
        rows = arrangeItems(items, order);
        stamp = observed;
        paint();
        railChanged?.();
      } else if (badges) {
        const updates = new Map();
        for (let i = 0; i < rows.length; i += limit) {
          const ids = rows.slice(i, i + limit).map(row => row.id);
          const page = await read('workspace_counts', { workspace_ids: ids }, pending);
          if (page.items.length !== ids.length || page.items.some(row => !ids.includes(row.id)))
            throw Error('Invalid outcome counts.');
          for (const row of page.items) updates.set(row.id, row);
        }
        if (current !== version) return;
        // Following again removes the field from the next counts response.
        if (prior === countVersion) panelCounts = null;
        rows = rows.map(({ uncovered_waiting, ...row }) => ({ ...row, ...updates.get(row.id) }));
        paint();
      }
      if (!people.hidden && (!members || needPeople)) {
        needPeople = false;
        const page = await read('people', {}, pending);
        if (current !== version) return;
        members = page.items;
        showPeople();
      }
      retry.hidden = true;
    } catch (error) {
      if (current !== version || signal.aborted) return;
      if (!rows) firstFailure = error;
      if (expired(error)) return;
      needList ||= full;
      needCounts ||= badges;
      needPeople ||= !people.hidden;
      text(retry, 'Directory unavailable. Retry');
      retry.hidden = false;
    } finally {
      pass?.resolve();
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
  retry.addEventListener('click', () => {
    if (opening?.retry()) return;
    firstFailure = null;
    void load();
  }, { signal });
  function clear() {
    panelCounts = null;
    version++;
    controller?.abort();
    controller = rows = members = selected = stamp = opening = firstPass = firstFailure = null;
    needList = needCounts = needPeople = false;
    retry.hidden = people.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    people.replaceChildren();
    paint();
  }
  signal.addEventListener('abort', clear, { once: true });
  return {
    clear, select,
    waitingRail(changed, lifetime) {
      if (changed) {
        railChanged = changed;
        lifetime.addEventListener('abort', () => {
          if (railChanged === changed) railChanged = null;
        }, { once: true });
      }
      return new Map(rows?.map(row => [row.id, row.title]));
    },
    showWaits(counts, complete) {
      // An older directory read can still provide names and order, but
      // must not put back a badge the reader just cleared in For you.
      countVersion++;
      panelCounts = { counts, complete };
      paint();
    },
    async first() {
      await load();
      if (!rows && firstFailure) throw firstFailure;
      return rows?.[0];
    },
    async lookup(id, fromFirst) {
      if (!rows || needList) {
        const pending = load();
        await (!rows && firstPass ? firstPass.promise : pending);
      } else if (!fromFirst) {
        // A switch may have cancelled the only poll that saw a follow
        // change. On first discovery the list itself is already fresh.
        needCounts = true;
        void load();
      }
      return rows?.find(row => row.id === id);
    },
    changed(keys, recheckCounts) {
      const kinds = new Set(keys.map(key => key.resource_kind));
      needList ||= ['outcome_order', 'workspace', 'participation'].some(k => kinds.has(k)) ||
        stamp != null && stamp !== live?.outcomes;
      needCounts ||= recheckCounts || ['topic', 'delivery', 'waiting', 'mark', 'whisper', 'acts', 'pipeline',
        'dossier_move', 'checks', 'outcome_color', 'unfollowed_outcomes'].some(k => kinds.has(k));
      needPeople ||= kinds.has('actors') || kinds.has('color') || needCounts && !keys.some(k => k.plain_agent_post);
      if (!rows || needList || needCounts || needPeople && !people.hidden) void load();
    },
  };
}
