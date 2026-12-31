const day = { time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone };
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const recentFirst = (a, b) => b.seq - a.seq;
const matches = (value, query) => value?.toLocaleLowerCase().includes(query);

const singleSpace = text => text.replace(/\s+/g, ' ');
const compact = text => singleSpace(text ?? '').trim();
const matchPattern = query => query && new RegExp(query.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&'), 'iu');

function matchingContext(text, pattern, allowance = 44) {
  const match = pattern && pattern.exec(text);
  if (!match) return null;
  let leading = Array.from(text.slice(Math.max(0, match.index - 90), match.index)).slice(-allowance).join('');
  if (match.index > leading.length) leading = leading.replace(/^[^\s]+\s+/, '');
  const after = text.slice(match.index + match[0].length);
  const ending = Array.from(after.slice(0, 280)).slice(0, 140).join('');
  return {
    before: (match.index > leading.length ? '…' : '') + leading,
    match: match[0],
    after: ending + (after.length > ending.length ? '…' : ''),
  };
}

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

export function openSearch({ page, opener, selection, scroll, session, workspace, currentTopic, inlineWords, parseBlocks, nameForId, refreshesContent, open, closed, enter }) {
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
  const [start, end, direction] = selection;
  const today = new Map(), stars = new Map(), names = new Map([['you', 'You']]);
  const chips = new Map(), rows = new Map();
  const running = new Set(), failed = new Map();
  let recent, person, selected, query = '', lookup, timer, pointer, previous, nextRow = 0;
  let queue = enter, concealedFocus, filterOrigin, pattern, indexPending = false;
  const indexed = new Map(), needsExcerpt = new Map(), visible = new Set(), attempted = new Set();
  // Only excerpts are kept. A publication invalidates the revision shortcut.
  const excerpts = new Map(), revisions = new Map();
  let outstanding = 0, excerptGeneration = 0;
  const stopWatching = session.live?.listen(event => {
    if (!refreshesContent(event)) return;
    excerptGeneration++;
    excerpts.clear();
    revisions.clear();
  });
  const onScreen = new win.IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && needsExcerpt.has(entry.target)) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    loadVisibleExcerpts();
  }, { root: dialog });
  signal.addEventListener('abort', () => { stopWatching?.(); onScreen.disconnect(); }, { once: true });

  // A clipped index snippet can start inside a quote, without its ">".
  // Decide from the message prefix, using the same block boundaries as the reader.
  const previews = new WeakMap();
  function blockWords(block) {
    if (block.kind === 'list') return block.items.map(item => inlineWords(item.words)).join(' ');
    if (block.kind === 'table') {
      return [block.head, ...block.rows].flatMap(row => row.cells.map(inlineWords)).join(' ');
    }
    return block.kind === 'code' ? block.words.text : inlineWords(block.words);
  }
  function preview(item) {
    if (previews.has(item)) return previews.get(item);
    const raw = item.body ?? (item.words || item.excerpt || item.filename || '');
    const blocks = item.body != null || /^ {0,3}>/m.test(raw) ? parseBlocks(raw) : null;
    const own = blocks?.filter(block => block.kind !== 'quote');
    const quoted = own?.length !== blocks?.length;
    const result = {
      text: compact(own ? own.map(blockWords).join(' ') : inlineWords(raw)),
      quoted,
      // A link destination, for example, can match Core but has no visible label match.
      ownSource: quoted ? own.map(block => raw.slice(block.start, block.end)).join('\n') : raw,
    };
    previews.set(item, result);
    return result;
  }

  function putMatch(node, context, fallback) {
    if (!context) { node.textContent = fallback; return; }
    node.classList.add('clew-search-matched');
    const before = singleSpace(context.before).trimStart().replace(/^… /, '…');
    node.replaceChildren(before, make('strong', 'clew-search-match', singleSpace(context.match)),
      singleSpace(context.after).trimEnd());
  }
  function stopExcerpt(row) {
    needsExcerpt.delete(row);
    visible.delete(row);
    onScreen.unobserve(row);
  }
  function watchExcerpt(row, message) {
    if (needsExcerpt.has(row)) return;
    needsExcerpt.set(row, message);
    onScreen.observe(row);
  }
  function putSource(message, result) {
    const { context, opening, name } = result;
    const excerpt = rows.get(message)?.excerpt;
    if (excerpt) {
      putMatch(excerpt.words, context, opening);
      if (name) excerpt.title.textContent = name;
    }
    const thread = indexed.get(message)?.thread;
    if (thread) putMatch(thread, result.short, opening);
  }
  function loadVisibleExcerpts() {
    if (!lookup || lookup.signal.aborted || indexPending || dialog.hidden) return;
    const guard = lookup.signal;
    for (const row of visible) {
      if (outstanding >= 2) break;
      const bounds = row.getBoundingClientRect(), frame = dialog.getBoundingClientRect();
      if (bounds.bottom <= frame.top || bounds.top >= frame.bottom) continue;
      const message = needsExcerpt.get(row);
      const term = query, match = pattern, generation = excerptGeneration;
      const cached = excerpts.get(JSON.stringify([message, revisions.get(message), term]));
      stopExcerpt(row);
      // Either the thread or the message can be visible first. They
      // share one source read, which fills both rows.
      if (cached) {
        putSource(message, cached);
        continue;
      }
      if (attempted.has(message)) continue;
      attempted.add(message);
      outstanding++;
      void session.api.view('source', { source_ref: { kind: 'message', id: message } },
        { signal: guard, readClass: 'background' }).then(source => {
        if (guard.aborted || generation !== excerptGeneration || source.source_ref?.id !== message ||
            source.instance_id !== session.bootstrap.instance_id || source.withheld || source.removal) return;
        const { text } = preview(source);
        const context = matchingContext(text, match);
        const result = {
          context, short: context && matchingContext(text, match, 10),
          opening: context ? '' : Array.from(text.slice(0, 560)).slice(0, 280).join('') || 'Open message',
          name: source.dossier?.name?.text,
        };
        revisions.set(message, source.revision);
        if (excerpts.size >= 80) excerpts.delete(excerpts.keys().next().value);
        excerpts.set(JSON.stringify([message, source.revision, term]), result);
        putSource(message, result);
      }).catch(() => {}).finally(() => {
        outstanding--;
        loadVisibleExcerpts();
      });
    }
  }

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
      if (heading === 'Sent to you') label.classList.add('clew-search-incoming');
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
  function showExcerpt(item, entry, { text, quoted }) {
    const { node, excerpt } = entry;
    const context = matchingContext(text, pattern) ?? (!quoted && indexed.get(item.message_id)?.context);
    if (context) {
      stopExcerpt(node);
      putMatch(excerpt.words, context, text);
    } else if (item.truncated && (item.matches || (quoted && matches(item.excerpt, query)))) {
      watchExcerpt(node, item.message_id);
    }
  }
  function addMessage(item, heading) {
    if (!item.message_id || !item.topic_id || item.withheld || item.removal) return;
    const excerpt = preview(item);
    if (query && excerpt.quoted && !item.truncated && !pattern.test(excerpt.text) && !matches(excerpt.ownSource, query) &&
        (item.matches || matches(item.words || item.excerpt, query))) return;
    const existing = rows.get(item.message_id);
    if (existing) {
      if (item.matches && !existing.excerpt.words.querySelector('.clew-search-match')) {
        showExcerpt(item, existing, excerpt);
      }
      return;
    }
    const sent = item.direction === 'sent' || item.author_id === session.bootstrap.actor;
    const name = item.names?.[0] || item.agents?.[0]?.name || names.get(item.author_id) || nameForId(item.author_id) || '';
    const row = button('clew-search-row ' + (sent ? 'clew-search-sent' : 'clew-search-received'));
    const byline = make('span', 'clew-search-byline');
    const stamp = item.sent_ms == null ? '' : time.format(item.sent_ms);
    const root = today.get(item.dossier_id) ?? recent?.find(row => row.message_id === item.dossier_id);
    const opening = root ? preview(root).text : excerpt.text;
    const dossier = compact(item.dossier_title).replace(/…$/, '').trimEnd();
    const title = make('span', '', dossier && item.dossier_title !== 'Dossier' &&
      !opening.startsWith(dossier) ? item.dossier_title : item.topic_title);
    if (sent) byline.append(title, make('span', 'clew-search-time', stamp));
    else {
      const face = make('span', 'clew-search-face', name.trim().slice(0, 2).toUpperCase());
      face.setAttribute('aria-hidden', 'true');
      row.append(face);
      byline.append(make('strong', '', name), make('span', 'clew-search-time', stamp), title);
    }
    const bubble = make('span', 'clew-search-bubble');
    if (query && item.truncated) bubble.classList.add('clew-search-context');
    const words = make('span', 'clew-search-excerpt', excerpt.text ||
      (query && item.truncated ? 'Matches further down' : 'Open message'));
    bubble.append(words);
    row.append(byline, bubble);
    append(item.message_id, { topic: item.topic_id, message: item.message_id }, row, heading);
    const entry = rows.get(item.message_id);
    entry.excerpt = { words, title, preview: excerpt };
    showExcerpt(item, entry, excerpt);
  }
  function addNames(answer, found, deferred) {
    const uncertainAccounts = [];
    for (const group of answer.groups) for (const hit of group.results) {
      const address = new URLSearchParams(hit.url?.split('?')[1]);
      const topic = address.get('topic'), message = address.get('message');
      if (!topic) continue;
      const thread = group.kind === 'dossier';
      const row = button('clew-search-row clew-search-name');
      if (thread) row.classList.add('clew-search-thread-name');
      const line = make('span', 'clew-search-name-line');
      const [account, topicTitle] = hit.path ?? [];
      const name = hit.title || topicTitle;
      const label = make('strong', 'clew-search-name-label', name);
      const key = group.kind + ':' + hit.id;
      if (workspace && account && !currentTopic(topic) && !rows.has(key)) {
        uncertainAccounts.push({ key, label, account, name });
      }
      line.append(label);
      if (thread) {
        const messageHit = hit.match?.field === 'message';
        const entry = messageHit ? rows.get(message) : null;
        const excerpt = make('span', 'clew-search-name-excerpt');
        const text = compact(inlineWords(hit.excerpt));
        // A selection inserted in the reading room can begin after the
        // entire daily preview. Only source can verify a later reply hit.
        const replyHit = messageHit && message !== hit.id;
        const messageContext = messageHit && !replyHit && matchingContext(text, pattern);
        if (messageHit) indexed.set(message, { context: messageContext, thread: excerpt });
        if (messageContext && entry && !entry.excerpt.preview.quoted && !entry.excerpt.words.querySelector('.clew-search-match')) {
          stopExcerpt(entry.node);
          putMatch(entry.excerpt.words, messageContext, entry.excerpt.words.textContent);
        }
        const letters = Array.from(hit.excerpt ?? '');
        const indexedMatch = hit.match?.end > hit.match?.start && !hit.excerpt?.includes('](') ? {
          before: (hit.match.start > 10 ? '…' : '') + letters.slice(Math.max(0, hit.match.start - 10), hit.match.start).join(''),
          match: letters.slice(hit.match.start, hit.match.end).join(''),
          after: letters.slice(hit.match.end).join(''),
        } : null;
        const showThread = () => {
          if (excerpt.querySelector('.clew-search-match')) return;
          const item = found.get(message) ?? today.get(message) ?? stars.get(message);
          const known = item ? preview(item) : entry?.excerpt.preview;
          if (replyHit || messageHit && (known?.quoted || /^ {0,3}>/m.test(hit.excerpt))) {
            const own = known?.text || '';
            const context = matchingContext(own, pattern, 10);
            putMatch(excerpt, context, item?.truncated ? own || 'Matches further down' : '');
            if (replyHit && !context && (!known || item?.truncated)) watchExcerpt(row, message);
          } else putMatch(excerpt, matchingContext(text, pattern, 10) ?? indexedMatch, text);
        };
        // The thread stays navigable while we check a clipped reply against
        // the daily results already in flight.
        if (replyHit && !entry && !today.has(message) && !found.has(message)) deferred.push(showThread);
        else showThread();
        line.append(excerpt);
      }
      row.append(line);
      append(key, { topic, message }, row, thread ? 'Threads' : 'Topics');
    }
    return uncertainAccounts;
  }
  async function labelOtherWorkspaces(candidates, needle, guard) {
    if (!candidates.length || guard.aborted) return;
    try {
      const answer = await session.api.view('search', {
        query: needle, workspace_id: workspace, kinds: ['topic', 'dossier'], limit: 24,
      }, { signal: guard, readClass: 'background' });
      if (guard.aborted || answer.partial) return;
      const local = new Set(answer.groups.flatMap(group => group.results.map(hit => group.kind + ':' + hit.id)));
      for (const { key, label, account, name } of candidates) {
        if (!local.has(key)) label.textContent = account + ' / ' + name;
      }
    } catch {
      // The destination is usable without the optional workspace label.
    }
  }
  function fadePeople() {
    const remaining = people.scrollWidth - people.clientWidth - people.scrollLeft;
    // The scroller can stop with just its padding off screen.
    const style = win.getComputedStyle(people);
    people.toggleAttribute('data-left', people.scrollLeft > parseFloat(style.paddingLeft));
    people.toggleAttribute('data-right', remaining > parseFloat(style.paddingRight));
  }
  function revealPerson(chip) {
    if (chip && !chip.hidden) chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  // Names arrive in pages and can disappear while typing. The container's
  // width alone doesn't tell us when the remaining names fit.
  const personSize = new win.ResizeObserver(() => {
    revealPerson(people.contains(doc.activeElement) ? doc.activeElement : chips.get(person));
    fadePeople();
  });
  personSize.observe(people);
  signal.addEventListener('abort', () => personSize.disconnect(), { once: true });
  people.addEventListener('scroll', fadePeople, { signal });
  people.addEventListener('focusin', event => revealPerson(event.target), { signal });
  function render() {
    for (const [id, name] of names) {
      let chip = chips.get(id);
      if (!chip) {
        chip = button('clew-search-person', name);
        chip.addEventListener('click', () => filterPerson(id));
        chips.set(id, chip);
        people.append(chip);
        personSize.observe(chip);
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
          if (!matches(item.excerpt, query) && !matches(item.dossier_title, query) &&
              !matches(item.topic_title, query)) continue;
          // Prefer the longer daily preview, even when it ruled out a
          // quote-only hit. A short star must not bring that reply back.
          if (preview(item).quoted && running.has('today') && !today.has(item.message_id)) continue;
          addMessage(today.get(item.message_id) ?? item, 'Starred');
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
    indexed.clear();
    attempted.clear();
    for (const row of needsExcerpt.keys()) stopExcerpt(row);
    onScreen.disconnect();
    queue = false;
    input.removeAttribute('aria-activedescendant');
    list.replaceChildren();
    list.scrollTop = 0;
  }
  function changeQuery() {
    const next = input.value.trim().toLocaleLowerCase();
    if (next === query) return;
    query = next;
    pattern = matchPattern(query);
    reset();
    lookup?.abort();
    failed.delete('lookup');
    running.delete('lookup');
    win.clearTimeout(timer);
    indexPending = false;
    if (!query) { render(); return; }
    lookup = new AbortController();
    const guard = lookup.signal, needle = input.value.trim();
    indexPending = !person;
    running.add('lookup');
    render();
    timer = win.setTimeout(() => fetchPart('lookup', async guard => {
      const found = new Map(), deferred = [];
      await Promise.allSettled([
        pages(read, 'jump_today', { ...day, search: needle }, guard, items => {
          for (const item of items) {
            if (!item.matches) continue;
            if (person === 'you' && item.direction !== 'sent') continue;
            if (person && person !== 'you' && !item.agents?.some(agent => agent.id === person)) continue;
            found.set(item.message_id, item);
            addMessage(item, 'Messages');
          }
        }),
        person ? Promise.resolve() : read('search', {
          query: needle, everywhere: true, kinds: ['topic', 'dossier'], limit: 24,
        }, guard).then(answer => {
          if (guard.aborted) return;
          void labelOtherWorkspaces(addNames(answer, found, deferred), needle, guard);
          if (answer.partial) throw new Error('Partial search');
        }).finally(() => {
          if (guard.aborted) return;
          indexPending = false;
          loadVisibleExcerpts();
        }),
      ]).then(results => {
        if (!guard.aborted) for (const show of deferred) show();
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
    revealPerson(chips.get(person));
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
  dialog.addEventListener('focusin', event => {
    dialog.classList.toggle('clew-search-names-active', people.contains(event.target));
  }, { signal });
  const shownChips = () => [...chips.values()].filter(chip => !chip.hidden);
  people.addEventListener('keydown', event => {
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      focus();
    } else if (key === 'ArrowLeft' || key === 'ArrowRight' ||
        (key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      const choices = shownChips(), index = choices.indexOf(doc.activeElement);
      const back = key === 'ArrowLeft' || (key === 'Tab' && event.shiftKey);
      const next = choices[index + (back ? -1 : 1)];
      if (!next && key === 'Tab') return; // Leave the row in the native tab order.
      event.preventDefault();
      next?.focus();
    }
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
      if (key === 'ArrowUp' && index <= 0 && shownChips().length) {
        shownChips().at(-1).focus();
        return;
      }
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
    // Star previews stop at 160 Unicode characters without a truncation flag.
    for (const item of items) {
      if (item.withheld || item.removal) continue;
      const id = item.message_id ?? item.id;
      stars.set(id, { ...item, message_id: id, truncated: Array.from(item.excerpt ?? '').length >= 160 });
    }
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
        loadVisibleExcerpts();
      }
    },
  };
}
