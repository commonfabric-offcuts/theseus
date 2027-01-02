import { actorChoice, actorName } from '../../web/actor-names.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { shownTime, spokenTime, watchDays } from '../../web/times.mjs';
import { initials, faceTone } from './cards.mjs';
import { activityPage, fillAgentLines, teamHeading, teamRows } from './team-activity.mjs';
import { membershipChanges } from './team-change.mjs';

let stylesheet;
function loadStyle() {
  return stylesheet ??= new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('team.css', import.meta.url).href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); stylesheet = null; reject(Error('Team styles unavailable.')); };
    document.head.append(link);
  });
}

function node(parent, tag, style, text = '') {
  const el = parent.ownerDocument.createElement(tag);
  if (style) el.className = style;
  el.textContent = text;
  parent.append(el);
  return el;
}
function button(parent, label, click) {
  const el = node(parent, 'button', '', label);
  el.type = 'button';
  el.onclick = click;
  return el;
}
function outside(parent, text, params) {
  const link = node(parent, 'a', '', text);
  link.href = '/?' + new URLSearchParams(params);
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'Open in the full app';
  return link;
}

export async function openTeam(host, options) {
  const { topicId, bootstrap, api, refresh, signal, close, message, navigate } = options;
  const { actor, instance_id, limits } = bootstrap;
  const doc = host.ownerDocument;
  const mutations = membershipChanges(options), added = new Map();
  const limit = Math.min(limits.page_max, 50);
  const get = id => doc.getElementById(id);
  const current = () => !signal.aborted && !api.peopleChecking && !get('clew').hidden;
  const read = async (view, args, scope = signal) => {
    const answer = await api.view(view, args, { signal: scope,
      ...(!header && options.openingReadOptions) });
    scope.throwIfAborted();
    return checkedView(answer, instance_id);
  };
  await loadStyle();
  signal.throwIfAborted();
  options.mountPhoneNav(host, close, signal).classList.add('team-phone');
  const path = node(host, 'div', 'team-path', get('topic-path').textContent);
  const title = node(host, 'h1', '', get('topic-title').textContent);
  title.id = 'team-topic-title';
  const summary = node(host, 'div', 'topic-summary');
  // Keep the reader at the same height while the tabs scroll with Team.
  const { tabs } = options, holder = get('topic-views');
  holder.style.height = holder.getBoundingClientRect().height + 'px';
  host.append(tabs);
  const feed = tabs.querySelector('.open-feed'), team = tabs.querySelector('.open-team');
  feed.disabled = false;
  feed.removeAttribute('aria-current');
  feed.addEventListener('click', () => close(), { signal });
  team.disabled = true;
  team.setAttribute('aria-current', 'page');
  const bar = node(host, 'div', 'team-bar');
  const heading = node(bar, 'h2', '', 'Team');
  heading.id = 'team-title';
  const modes = node(bar, 'nav', 'team-actions');
  node(modes, 'strong', '', 'List').setAttribute('aria-current', 'page');
  outside(modes, 'Cards', { topic: topicId, view: 'agents' });
  const add = button(modes, 'Add', () => toggleAdd(picker.hidden));
  // Reserve Add's space so a press on Cards keeps its target during load.
  add.inert = true;
  add.setAttribute('aria-expanded', 'false');
  const picker = node(host, 'section', 'team-picker');
  add.setAttribute('aria-controls', picker.id = 'team-picker');
  picker.hidden = true;
  const input = node(picker, 'input');
  input.type = 'search';
  input.autocomplete = 'off';
  input.placeholder = 'Add a person or an agent';
  input.setAttribute('aria-label', input.placeholder);
  const matches = node(picker, 'div', 'team-matches');
  const admin = node(picker, 'nav', 'team-actions');
  const status = node(host, 'div', 'team-status', 'Loading team…');
  status.setAttribute('role', 'status');
  const check = button(host, 'Check change', () => {
    const prior = mutations.outstanding();
    if (prior) void change(prior.actor_id, prior.present);
  });
  check.hidden = !mutations.outstanding();
  const retry = button(host, 'Retry', () => {
    if (opening?.retry()) return;
    stopped = false;
    void update();
  });
  const list = node(host, 'div', 'team-rows');
  const older = button(host, 'Older activity', () => update(true));
  retry.hidden = older.hidden = true;
  let header, activity, loading, changing, directory, directoryRead, stopped = false, openingNow = false, refreshPending = false;
  const opening = options.openingRetries?.(signal, value => {
    if (signal.aborted) return;
    status.textContent = value ? options.openingTeamWords : '';
    host.toggleAttribute('data-opening-retry', Boolean(value));
    retry.hidden = !value;
  });
  const mayAdd = topic => topic.kind === 'topic' && topic.workspace_id !== 'w-people' &&
    !topic.archived && !topic.replaced_by;

  function paint() {
    const { topic, participants } = header;
    const rows = teamRows(header, activity, actor);
    title.textContent = topic.title;
    path.textContent = get('topic-path').textContent;
    const selected = doc.querySelector('#outline [aria-current=page]');
    const unread = selected?.dataset.topicId === topicId ? Number(selected.dataset.unread) : 0;
    summary.replaceChildren();
    if (unread) node(summary, 'strong', '', unread + ' new');
    if (activity.last != null) summary.append((unread ? ', last ' : 'Last ') + shownTime(activity.last));
    heading.textContent = teamHeading(rows);
    add.inert = !mayAdd(topic);
    if (add.inert && !picker.hidden) toggleAdd(false);
    admin.replaceChildren();
    if (bootstrap.people_admin) outside(admin, 'Invite someone new', { people: '' });
    if ([topic.owner_id, topic.coordinator_id].includes(actor)) outside(admin, 'New agent', { team: topic.workspace_id, new: 'agent' });
    const focused = doc.activeElement;
    const was = focused?.closest('.team-row')?.dataset.actor;
    const fragment = doc.createDocumentFragment();
    for (const { person, name, own, today, asks, line } of rows) {
      const id = person.actor_id;
      const row = node(fragment, 'article', 'team-row');
      row.dataset.actor = id;
      const meta = node(row, 'div', 'team-meta');
      if (line) {
        const time = node(meta, 'time', '', spokenTime(line.ms, 'dayShort'));
        time.dateTime = new Date(line.ms).toISOString();
        time.title = shownTime(line.ms);
      }
      const face = node(meta, 'span', 'message-face', own ? 'You' : initials(name));
      face.setAttribute('aria-hidden', 'true');
      face.dataset.tone = own ? 'you' : faceTone(id);
      const label = own ? name : actorChoice(person, participants);
      node(meta, 'strong', 'team-name', label);
      if (today) node(meta, 'span', '', today);
      if (asks) node(meta, 'strong', 'team-ask', 'Asks you');
      const actions = node(meta, 'div', 'team-actions');
      if (added.has(id) && added.get(id) !== person.epoch) added.delete(id);
      if (added.has(id) && topic.reader_manages && !add.inert)
        button(actions, 'Undo', () => change(id, false, person.epoch));
      if (!own) {
        if (person.receiving && !person.seat_ended && !topic.archived && !topic.replaced_by &&
            topic.kind === 'topic' && topic.workspace_id !== 'w-people') {
          const send = button(actions, 'Message', () => { if (current()) close(() => message({ id, label })); });
          send.title = 'Start a public thread addressed to ' + label;
        }
        outside(actions, 'More', person.kind === 'agent' ? { team: topic.workspace_id, member: id } : { person: id });
      }
      if (line) {
        const link = node(row, 'a', 'team-line', line.text);
        link.href = '/clew/?' + new URLSearchParams({ topic: topicId, message: line.id });
        link.onclick = event => {
          if (event.button || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
          event.preventDefault();
          if (current()) void navigate(link.href);
        };
      }
    }
    list.replaceChildren(fragment);
    if (was) Array.from(list.querySelectorAll('a,button')).find(el =>
      el.closest('.team-row').dataset.actor === was && el.textContent === focused.textContent)?.focus({ preventScroll: true });
    older.hidden = activity.cursor == null;
    renderMatches();
  }

  async function update(more = false) {
    if (stopped) return;
    if (openingNow) { refreshPending = true; return; }
    loading?.abort();
    loading = new AbortController();
    const scope = AbortSignal.any([signal, loading.signal]);
    older.disabled = true;
    retry.hidden = true;
    try {
      const prior = more ? activity : null;
      const target = { topic_id: topicId };
      async function load() {
        const feed = () => read('topic_messages', { ...target, direction: 'before', window_snapshot: true,
          limit, ...(prior && { cursor: prior.cursor }) }, scope);
        if (openingNow) return [await read('topic', target, scope), await feed()];
        return Promise.all([prior ? header : read('topic', target, scope), feed()]);
      }
      openingNow = !header && Boolean(opening);
      const [fresh, page] = openingNow ? await opening.read(load) : await load();
      openingNow = false;
      scope.throwIfAborted();
      if (fresh.topic.id !== topicId) throw Error('Wrong topic.');
      const next = activityPage(fresh, page, prior);
      header = fresh;
      activity = next;
      if (status.textContent === 'Loading team…' || status.textContent === 'Couldn’t refresh Team.') status.textContent = '';
      paint();
      if (more || !next.cursor) return;
      // At most one optional batch. It may be unavailable to readers
      // invited directly to the topic, who still have the public feed.
      const agents = [...next.rows.values()].filter(row => !row.line && row.person.kind === 'agent')
        .map(row => row.person.actor_id).slice(0, limits.team_card_message_agents ?? 32);
      if (!agents.length) return;
      const cards = await read('workspace_team_card_messages', { ...target, workspace_id: header.topic.workspace_id,
        actor_ids: agents, allow_missing: true, limit: 1 }, scope).catch(() => null);
      if (cards && !scope.aborted) {
        fillAgentLines(next, cards, topicId, agents);
        paint();
      }
    } catch {
      if (scope.aborted) return;
      if (more) return update();
      if (openingNow) stopped = true;
      openingNow = false;
      list.replaceChildren();
      toggleAdd(false);
      summary.replaceChildren();
      heading.textContent = 'Team';
      add.inert = true;
      older.hidden = true;
      status.textContent = 'Couldn’t refresh Team.';
      retry.hidden = false;
    } finally {
      if (!scope.aborted) {
        older.disabled = false;
        if (refreshPending) {
          refreshPending = false;
          if (header && !stopped) void update();
        }
      }
    }
  }

  async function change(id, present, epoch) {
    if (changing || !current()) return;
    changing = true;
    check.disabled = add.disabled = true;
    list.inert = picker.inert = true;
    try {
      const result = await mutations.change(header, id, present, epoch);
      signal.throwIfAborted();
      if (present) added.set(id, result.epoch);
      else added.delete(id);
      status.textContent = present ? 'Added to this topic.' : 'Addition undone.';
      toggleAdd(false);
      void refresh();
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = mutations.outstanding() ? 'The change is unconfirmed.' : error.message;
    } finally {
      changing = false;
      if (!signal.aborted) {
        check.disabled = add.disabled = false;
        list.inert = picker.inert = false;
        check.hidden = !mutations.outstanding();
        void update();
      }
    }
  }

  function renderMatches() {
    if (!directory || picker.hidden) return;
    const typed = input.value.trim().replace(/^@/, '').toLowerCase();
    const eligible = directory.filter(person => !activity.rows.has(person.id) && !person.seat_ended &&
      !person.outside && (person.id.toLowerCase().includes(typed) || actorName(person).toLowerCase().includes(typed)));
    matches.replaceChildren();
    for (const [kind, label] of [['human', 'People'], ['agent', 'Agents']]) {
      const group = eligible.filter(person => person.kind === kind);
      if (!group.length) continue;
      node(matches, 'h3', '', label);
      for (const person of group) {
        const choice = button(matches, '', () => change(person.id, true));
        const face = node(choice, 'span', 'message-face', initials(actorName(person)));
        face.setAttribute('aria-hidden', 'true');
        face.dataset.tone = faceTone(person.id);
        node(choice, 'strong', 'team-name', actorChoice(person, directory));
        choice.dataset.id = person.id;
      }
    }
    if (!eligible.length) matches.textContent = typed ? 'No matching names.' : 'No one else to add.';
  }
  async function toggleAdd(show) {
    directoryRead?.abort();
    directory = undefined;
    add.setAttribute('aria-expanded', String(show));
    add.textContent = show ? 'Close' : 'Add';
    picker.hidden = !show;
    input.value = '';
    matches.replaceChildren();
    if (!show) return;
    input.focus();
    matches.textContent = 'Looking up names…';
    directoryRead = new AbortController();
    const scope = AbortSignal.any([signal, directoryRead.signal]);
    const entries = [];
    try {
      let cursor;
      do {
        const page = await read('actors', { limit, ...(cursor && { cursor }) }, scope);
        if (page.next_cursor != null && (!page.items.length || typeof page.next_cursor !== 'string' ||
            !page.next_cursor || page.next_cursor === cursor)) throw Error('Invalid cursor.');
        entries.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      scope.throwIfAborted();
      directory = entries;
      renderMatches();
    } catch {
      if (scope.aborted) return;
      matches.replaceChildren('Couldn’t load names. ');
      button(matches, 'Retry', () => toggleAdd(true));
    }
  }
  input.oninput = renderMatches;
  picker.onkeydown = event => {
    if (!event.isComposing && event.key === 'Escape') {
      event.preventDefault();
      toggleAdd(false);
      add.focus();
    }
  };
  host.hidden = false;
  host.scrollTop = 0;
  feed.focus({ preventScroll: true });
  signal.addEventListener('abort', watchDays({ doc, win: doc.defaultView, repaint: update }), { once: true });
  void update();
  return { update };
}
