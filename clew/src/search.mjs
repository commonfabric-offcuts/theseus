const day = { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const recentFirst = (a, b) => b.seq - a.seq;
const matches = (value, query) => value?.toLocaleLowerCase().includes(query);

let style;
export function loadSearchStyle(doc) {
  return style ??= new Promise((resolve, reject) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./search.css', import.meta.url);
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      style = null;
      reject(new Error('Search style unavailable'));
    };
    doc.head.append(link);
  });
}

async function pages(read, view, args, signal, add) {
  let cursor;
  do {
    const answer = await read(view, { ...args, limit: 100, ...(cursor != null && { cursor }) }, signal);
    if (signal.aborted) return;
    add(answer.items);
    if (answer.next_cursor != null && JSON.stringify(answer.next_cursor) === JSON.stringify(cursor)) {
      throw new Error('Repeated search page');
    }
    cursor = answer.next_cursor;
  } while (cursor != null);
}

export function openSearch({ page, opener, session, open, closed, enter }) {
  const doc = page.ownerDocument, win = doc.defaultView;
  const read = (name, args, signal) => session.api.view(name, args, { signal });
  const make = (tag, cls, text) => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  };
  const button = (cls, text) => {
    const node = make('button', cls, text);
    node.type = 'button';
    return node;
  };
  const dialog = make('dialog', 'clew-search-sheet'), input = make('input', 'clew-search-field');
  const bar = make('div', 'clew-search-bar'), icon = make('span', 'clew-search-icon');
  const people = make('div', 'clew-search-people'), list = make('div', 'clew-search-results');
  const status = make('p', 'clew-search-status'), retry = button('clew-search-retry', 'Retry');
  const feedback = make('div', 'clew-search-feedback'), closeButton = button('clew-search-close', 'Close');
  const mobile = win.matchMedia('(max-width: 760px)');
  const updatePlaceholder = () => {
    input.placeholder = mobile.matches ? 'Search today' : 'Search today’s messages, topics and threads';
  };
  updatePlaceholder();
  dialog.setAttribute('aria-label', 'Search');
  input.setAttribute('aria-label', 'Search messages, topics and threads');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'clew-search-results');
  input.autocomplete = 'off';
  input.autocapitalize = 'off';
  input.spellcheck = false;
  input.maxLength = 256;
  icon.setAttribute('aria-hidden', 'true');
  list.id = 'clew-search-results';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Search results');
  status.setAttribute('role', 'status');
  retry.hidden = true;
  feedback.append(status, retry);
  bar.append(icon, input, closeButton);
  dialog.append(bar, people, list, feedback);
  page.append(dialog);

  const lifetime = new AbortController(), signal = lifetime.signal;
  const start = opener.selectionStart, end = opener.selectionEnd, direction = opener.selectionDirection;
  const scroll = { top: win.scrollY, left: win.scrollX, behavior: 'instant' };
  const today = new Map(), stars = new Map(), names = new Map([['you', 'You']]);
  const chips = new Map(), rows = new Map();
  const running = new Set(), failed = new Map();
  let recent, person, selected, query = '', lookup, timer, pointer, previous, nextRow = 0;
  let queue = enter, concealedFocus, filterOrigin;

  function focus() { input.focus({ preventScroll: true }); }
  function close(restore = true) {
    if (signal.aborted) return;
    lifetime.abort();
    lookup?.abort();
    win.clearTimeout(timer);
    dialog.close();
    dialog.remove();
    closed();
    if (restore && !page.hidden && opener.isConnected) {
      opener.focus({ preventScroll: true });
      if (start != null && end != null) opener.setSelectionRange(start, end, direction);
      win.scrollTo(scroll);
    }
  }
  function choose(row) {
    if (!row || dialog.hidden) return;
    close();
    open(row);
  }
  function pick(entry, reveal = false) {
    if (!entry || entry === selected) return;
    selected?.node.setAttribute('aria-selected', 'false');
    selected = entry;
    entry.node.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', entry.node.id);
    if (reveal) entry.node.scrollIntoView({ block: 'nearest' });
  }
  // A result is appended once per query. Slower sources can add rows after
  // the active result without replacing its node or changing its position.
  function append(key, value, node, heading) {
    if (rows.has(key)) return;
    if (heading && heading !== previous) {
      const label = make('div', 'clew-search-heading', heading);
      label.setAttribute('aria-hidden', 'true');
      list.append(label);
    }
    previous = heading;
    node.id = 'clew-search-result-' + (++nextRow);
    node.dataset.key = key;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');
    node.tabIndex = -1;
    const entry = { node, value };
    rows.set(key, entry);
    list.append(node);
    if (!selected) pick(entry);
  }
  function addMessage(item, heading) {
    if (!item.message_id || !item.topic_id || item.withheld || item.removal) return;
    const sent = item.direction === 'sent' || item.author_id === session.bootstrap.actor;
    const name = item.names?.[0] || item.agents?.[0]?.name || '';
    const row = button('clew-search-row ' + (sent ? 'clew-search-sent' : 'clew-search-received'));
    const byline = make('span', 'clew-search-byline');
    const stamp = item.sent_ms == null ? '' : time.format(item.sent_ms);
    const title = item.dossier_title || item.topic_title || '';
    if (sent) byline.append(make('span', '', title), make('span', 'clew-search-time', stamp));
    else {
      const face = make('span', 'clew-search-face', name.trim().slice(0, 2).toUpperCase());
      face.setAttribute('aria-hidden', 'true');
      row.append(face);
      byline.append(make('strong', '', name), make('span', 'clew-search-time', stamp), make('span', '', title));
    }
    const excerpt = (item.words || item.excerpt || item.filename || '').replace(/\s+/g, ' ').trim();
    const bubble = make('span', 'clew-search-bubble');
    bubble.append(make('span', 'clew-search-excerpt', excerpt));
    row.append(byline, bubble);
    append(item.message_id, { topic: item.topic_id, message: item.message_id }, row, heading);
  }
  function addName(kind, id, topic, message, title, path) {
    const row = button('clew-search-row clew-search-name');
    row.append(make('strong', '', title));
    if (path) row.append(make('span', 'clew-search-byline', path));
    const thread = kind === 'dossier';
    append(kind + ':' + id, { topic, message }, row, thread ? 'Threads' : 'Topics');
  }
  function addNames(answer) {
    for (const group of answer.groups) for (const hit of group.results) {
      const address = new URLSearchParams(hit.url?.split('?')[1]);
      const topic = address.get('topic');
      if (topic) {
        const detail = [hit.path?.join(' / '), group.kind === 'dossier' && hit.excerpt].filter(Boolean).join(' · ');
        addName(group.kind, hit.id, topic, address.get('message'), hit.title, detail);
      }
    }
  }
  function render() {
    for (const [id, name] of names) {
      let chip = chips.get(id);
      if (!chip) {
        chip = button('clew-search-person', name);
        chip.addEventListener('click', () => filterPerson(id));
        chips.set(id, chip);
        people.append(chip);
      }
      chip.setAttribute('aria-pressed', String(id === person));
      chip.hidden = Boolean(!person && query && !matches(name, query));
    }
    if (!query && !person && recent) {
      for (const [direction, title] of [['sent', 'You sent'], ['received', 'Sent to you']]) {
        for (const item of recent.filter(item => item.direction === direction).sort(recentFirst)) addMessage(item, title);
      }
      if (queue && !dialog.hidden) {
        queue = false;
        const own = recent.filter(item => item.direction === 'sent').sort(recentFirst)[0];
        const first = rows.get(own?.message_id) ?? rows.values().next().value;
        if (first) { choose(first.value); return; }
      }
    } else if (query || person) {
      const include = item => !person || (person === 'you' ? item.direction === 'sent' :
        item.agents?.some(agent => agent.id === person));
      for (const item of today.values()) {
        if (include(item) && (!query || matches(item.words, query) || matches(item.dossier_title, query) ||
            matches(item.topic_title, query) || matches(names.get(person), query))) addMessage(item, 'Messages');
      }
      if (!person) {
        for (const item of stars.values()) {
          if (matches(item.excerpt, query) || matches(item.dossier_title, query) ||
              matches(item.topic_title, query)) addMessage(item, 'Starred');
        }
      }
    }
    const loading = [...running].some(name => query || person || name === 'recent');
    const errors = [...failed.keys()].some(name => query || person || name === 'recent' || name === 'today');
    const line = errors ? "Some results couldn't load" : loading ? 'Looking for messages…' : rows.size ? '' : 'No matches';
    if (status.textContent !== line) status.textContent = line;
    retry.hidden = !errors;
  }
  async function fetchPart(name, task, guard = signal) {
    running.add(name);
    failed.delete(name);
    render();
    try {
      await task(guard);
    } catch {
      if (!guard.aborted) failed.set(name, { task, guard });
    } finally {
      if (!guard.aborted) {
        running.delete(name);
        render();
      }
    }
  }
  function reset() {
    selected = null;
    previous = null;
    rows.clear();
    queue = false;
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    list.scrollTop = 0;
  }
  function changeQuery() {
    const next = input.value.trim().toLocaleLowerCase();
    if (next === query) return;
    query = next;
    reset();
    lookup?.abort();
    failed.delete('lookup');
    running.delete('lookup');
    win.clearTimeout(timer);
    if (!query) { render(); return; }
    lookup = new AbortController();
    const guard = lookup.signal, needle = input.value.trim();
    running.add('lookup');
    render();
    timer = win.setTimeout(() => fetchPart('lookup', async guard => {
      await Promise.allSettled([
        pages(read, 'jump_today', { ...day, search: needle }, guard, items => {
          for (const item of items) {
            if (!item.matches) continue;
            if (person === 'you' && item.direction !== 'sent') continue;
            if (person && person !== 'you' && !item.agents?.some(agent => agent.id === person)) continue;
            addMessage(item, 'Messages');
          }
        }),
        person ? Promise.resolve() : read('search', {
          query: needle, everywhere: true, kinds: ['topic', 'dossier'], limit: 24,
        }, guard).then(answer => {
          if (guard.aborted) return;
          addNames(answer);
          if (answer.partial) throw new Error('Partial search');
        }),
      ]).then(results => {
        if (results.some(result => result.status === 'rejected')) throw new Error('Search was incomplete');
      });
    }, guard), 120);
  }
  function filterPerson(id) {
    if (id && !person) filterOrigin = { scroll: list.scrollTop, key: selected?.node.dataset.key };
    person = id === person ? null : id;
    const saved = !person && filterOrigin;
    reset();
    const words = query;
    query = '';
    if (words) changeQuery();
    else render();
    if (saved) {
      pick(rows.get(saved.key));
      list.scrollTop = saved.scroll;
      filterOrigin = null;
    }
    focus();
  }
  function unwind() {
    if (person) filterPerson(person);
    else close();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); unwind(); }, { signal });
  dialog.addEventListener('click', event => {
    if (event.target === dialog && !mobile.matches) close();
    else choose(rows.get(event.target.closest('[data-key]')?.dataset.key)?.value);
  }, { signal });
  dialog.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    const moved = pointer ? event.clientX !== pointer.x || event.clientY !== pointer.y :
      event.movementX || event.movementY;
    pointer = { x: event.clientX, y: event.clientY };
    if (moved) pick(rows.get(event.target.closest('[data-key]')?.dataset.key));
  }, { signal });
  closeButton.addEventListener('click', () => close(), { signal });
  retry.addEventListener('click', () => {
    focus();
    for (const [name, { task, guard }] of [...failed]) void fetchPart(name, task, guard);
  }, { signal });
  mobile.addEventListener('change', updatePlaceholder, { signal });
  input.addEventListener('input', changeQuery, { signal });
  input.addEventListener('keydown', event => {
    const { key } = event;
    if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (key === 'ArrowLeft' && person && input.selectionEnd === 0) {
      event.preventDefault();
      unwind();
    } else if (key === 'Enter') {
      event.preventDefault();
      if (selected) choose(selected.value);
      else if (!recent && !query && !person && running.has('recent')) queue = true;
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      queue = false;
      const options = [...rows.values()], index = options.indexOf(selected);
      pick(options[Math.max(0, Math.min(options.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))], true);
    }
  }, { signal });

  dialog.showModal();
  focus();
  void fetchPart('recent', async guard => {
    const answer = await read('jump_today', { ...day, recent: true }, guard);
    if (!guard.aborted) recent = answer.items;
  });
  void fetchPart('today', guard => pages(read, 'jump_today', day, guard, items => {
    for (const item of items) {
      today.set(item.message_id, item);
      for (const agent of item.agents ?? []) names.set(agent.id, agent.name);
    }
    render();
  }));
  void fetchPart('stars', guard => pages(read, 'stars', { jump: true }, guard, items => {
    for (const item of items) stars.set(item.message_id ?? item.id, { ...item, message_id: item.message_id ?? item.id });
    render();
  }));
  return {
    close, focus,
    conceal(hidden) {
      if (dialog.hidden === hidden) return;
      if (hidden) concealedFocus = doc.activeElement;
      dialog.hidden = hidden;
      if (!hidden) {
        (dialog.contains(concealedFocus) ? concealedFocus : input).focus({ preventScroll: true });
        if (queue && recent) render();
      }
    },
  };
}
