import { afterPaint } from '../../web/after-paint.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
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
export function mountOutcomes({ api, bootstrap, live, refreshes }, signal, choose, moved, expired, paintFolders) {
  const nav = get('outcomes'), people = get('people'), toggle = get('show-people');
  const retry = get('retry-outcomes'), name = get('outcome-name');
  const directoryRetry = retry.textContent;
  const buttons = new Map();
  const totals = new Map();
  const limit = Math.min(50, bootstrap.limits.page_max);
  let rows, selected, stamp, controller, version = 0;
  let needList = false, needCounts = false, needPeople = false, members;
  let visible, batch, directoryFailed = false;
  function accept(target, page, sequence) {
    if (visible !== target || sequence < target.applied) return;
    const counts = folderCounts(page, target.id, bootstrap.instance_id);
    // An omitted outcome didn't fit. Only an explicit empty map clears it.
    if (!counts) return;
    target.applied = sequence;
    if (sequence > target.pendingSequence) target.pending?.abort();
    totals.delete(target.id);
    totals.set(target.id, counts);
    if (totals.size > 4) totals.delete(totals.keys().next().value);
    paintFolders();
  }
  // A first count can be refused long after the list has painted. Never
  // hold the directory loader, including a change of membership, behind it.
  async function readFolders(target) {
    target.pending?.abort();
    const sequence = target.pendingSequence = ++target.sequence;
    const pending = target.pending = new AbortController();
    const { signal } = pending;
    const owner = refreshes?.owner(signal, () => {});
    try {
      const page = await api.view('workspace_counts', { workspace_ids: [target.id], folder_counts: true },
        owner?.options ?? { signal, readClass: 'background', quietBusy: true, whileBusy: () => !signal.aborted });
      if (signal.aborted) return;
      checkedView(page, bootstrap.instance_id);
      if (page.items?.length === 1 && page.items[0].id === target.id) accept(target, page, sequence);
    } catch (error) {
      if (!signal.aborted) expired(error);
    } finally {
      owner?.finish();
      if (target.pending === pending) target.pending = null;
    }
  }
  function painted(id) {
    if (id === visible?.id) return;
    visible?.pending?.abort();
    visible = null;
    if (!id) return;
    const visit = visible = { id, ready: false, sequence: 0, applied: 0 };
    afterPaint(window, () => {
      if (visit !== visible || signal.aborted) return;
      visit.ready = true;
      void readFolders(visit);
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
  function paintRetry() {
    retry.hidden = !directoryFailed && !batch?.warned;
    if (retry.hidden) return;
    text(retry, directoryFailed ? directoryRetry : 'Retry');
    if (directoryFailed) retry.removeAttribute('aria-label');
    else retry.setAttribute('aria-label', 'Retry updating counts');
  }
  function stopCounts() {
    if (!batch) return;
    batch.controller.abort();
    clearTimeout(batch.timer);
    clearTimeout(batch.deadline);
    batch = null;
    paintRetry();
  }
  // Keep the failed page and the preceding pages together. A refusal
  // must not hold a directory reload or require a second arrival.
  function updateCounts(target) {
    const updates = new Map(), order = rows.map(row => row.id);
    const index = target ? order.indexOf(target.id) : -1;
    if (index > 0) order.unshift(...order.splice(index, 1));
    const job = batch = { controller: new AbortController() };
    const { signal } = job.controller;
    const warn = () => {
      if (signal.aborted) return;
      job.warned = true;
      paintRetry();
    };
    const owner = refreshes?.owner(signal, warn);
    const options = owner?.options ?? { signal, readClass: 'background', quietBusy: true, retryBusy: false };
    let offset = 0, reading = false;
    async function resume() {
      if (reading || signal.aborted) return;
      clearTimeout(job.timer);
      reading = true;
      try {
        for (; offset < order.length; offset += limit) {
          const ids = order.slice(offset, offset + limit);
          // Core keeps whole folder maps in request order until the
          // response fills. Only the selected outcome's batch needs them.
          const folders = offset === 0 && index >= 0;
          const sequence = folders && ++target.sequence;
          const args = { workspace_ids: ids, ...(folders && { folder_counts: true }) };
          const page = await api.view('workspace_counts', args, options);
          if (signal.aborted) return;
          checkedView(page, bootstrap.instance_id);
          if (!Array.isArray(page.items) || page.items.length !== ids.length ||
              !ids.every(id => page.items.some(row => row?.id === id)))
            throw Error('Invalid outcome counts.');
          if (folders) accept(target, page, sequence);
          for (const row of page.items) updates.set(row.id, row);
        }
        rows = rows.map(row => ({ ...row, ...updates.get(row.id) }));
        stopCounts();
        paint();
      } catch (error) {
        if (signal.aborted || expired(error)) return;
        if (readFailure(error).kind !== 'retry') return warn();
        job.deadline ??= setTimeout(warn, 30000);
        job.timer = setTimeout(resume, 3000);
      } finally {
        reading = false;
      }
    }
    job.retry = () => { if (!refreshes?.retry(signal)) void resume(); };
    void resume();
  }
  const load = reloader(async () => {
    const current = version;
    const full = !rows || needList;
    const badges = needCounts;
    const target = visible?.ready ? visible : null;
    let awaitingFolders = target && full;
    needList = needCounts = false;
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
        if (visible && !seen.has(visible.id)) painted(null);
        stamp = observed;
        paint();
        awaitingFolders = false;
        if (target && visible === target) void readFolders(target);
      } else if (badges) updateCounts(target);
      if (!people.hidden && (!members || needPeople)) {
        needPeople = false;
        const page = await read('people', {});
        if (current !== version) return;
        members = page.items;
        showPeople();
      }
      directoryFailed = false;
      paintRetry();
    } catch (error) {
      if (current !== version || signal.aborted || expired(error)) return;
      needList ||= full;
      needPeople ||= !people.hidden;
      // The topic cursor may already cover the arrival. Don't require
      // another event, or a directory retry, to reveal it in a closed folder.
      if (awaitingFolders && visible === target && readFailure(error).kind === 'retry') void readFolders(target);
      directoryFailed = true;
      paintRetry();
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
    if (batch?.warned) batch.retry();
    if (directoryFailed) void load();
  }, { signal });
  function clear() {
    version++;
    directoryFailed = false;
    stopCounts();
    painted(null);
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
      if (needList || needCounts) stopCounts();
      if (!needCounts && !needList && visible?.ready && kinds.has('folder')) void readFolders(visible);
      needPeople ||= kinds.has('actors') || kinds.has('color') || needCounts && !keys.some(k => k.plain_agent_post);
      if (!rows || needList || needCounts || needPeople && !people.hidden) void load();
    },
  };
}
