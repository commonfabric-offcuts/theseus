import { commandLetter, onMac } from './writing-input.mjs';
import { messagePreview, messageParagraphPreview } from './message-preview.mjs';

export function jumpShortcut(event, mac = onMac()) {
  const { key, code, altKey, metaKey, ctrlKey, target } = event;
  if (event.isComposing || event.defaultPrevented || !commandLetter({key, code, altKey, metaKey, ctrlKey}, 'k', mac)) return false;
  return Boolean(event.shiftKey || !(target?.isContentEditable ||
    target?.closest?.('input,textarea,select,[role="textbox"],[contenteditable]:not([contenteditable="false"])')));
}

export async function jumpPages(read, name, args, signal, append) {
  let cursor;
  while (!signal.aborted) {
    const page = await read(name, { ...args, limit:100, ...(cursor == null ? {} : {cursor}) }, signal);
    if (signal.aborted) return;
    append(page.items);
    if (page.next_cursor == null) return;
    if (JSON.stringify(page.next_cursor) === JSON.stringify(cursor)) throw new Error('Repeated page');
    cursor = page.next_cursor;
  }
}

const visible = item => !item.withheld && !item.removal;
const newest = (a,b) => b.sent_ms - a.sent_ms || b.seq - a.seq;

// Matching one message admits its agent. Counts always describe the whole day.
export function jumpRows(messages, stars, text, agent, extra = new Set(), recent = []) {
  const needle = text.trim().toLowerCase();
  const matches = value => (value || '').toLowerCase().includes(needle);
  const hit = m => matches(m.dossier_title) || matches(m.words) || extra.has(m.message_id);
  if (agent) return messages.filter(m => visible(m) && m.agents.some(a => a.id === agent.id) &&
    (matches(agent.name) || hit(m))).sort(newest).map(message => ({key:'message:' + message.message_id, message}));
  const byAgent = new Map();
  for (const m of messages) {
    if (!visible(m)) continue;
    for (const a of m.agents) {
      let row = byAgent.get(a.id);
      if (!row) {
        row = {key:'agent:' + a.id, agent:a, sent:0, received:0, latest:m, match:matches(a.name)};
        byAgent.set(a.id, row);
      }
      row[m.direction]++;
      if (newest(m, row.latest) < 0) row.latest = m;
      row.match ||= hit(m);
    }
  }
  const agents = [...byAgent.values()].filter(r => r.match).sort((a,b) => newest(a.latest, b.latest));
  const groups = needle ? [] : ['sent','received'].flatMap(direction => recent
    .filter(m => visible(m) && m.direction === direction).sort((a,b) => b.seq - a.seq).slice(0,3)
    .map(message => ({key:'recent:' + message.message_id, message,
      heading:direction === 'sent' ? 'You sent' : 'Sent to you'})));
  return groups.concat(agents, stars.filter(m => visible(m) && (matches(m.dossier_title) || matches(m.excerpt)))
    .sort((a,b) => b.star - a.star).map(message => ({key:'star:' + message.message_id, message, star:true})));
}

export function installDesktopJump({win, current, read, open}) {
  const desktop = win.matchMedia('(min-width: 761px) and (pointer: fine)');
  let sheet;
  function dismiss() { sheet?.close(); }
  function removed(id) { sheet?.invalidate([id]); }
  function actorChanges(items) {
    if (!sheet) return;
    // Keep an open sheet in place on arrivals. Edits, removals and access
    // changes can invalidate existing words, files or reply relationships.
    if (!items || items.some(item => ['workspace','participation','file_carriers','dossier_move','edit']
      .includes(item.resource_kind))) return sheet.invalidate(null);
    const ids = items.filter(item => item.resource_kind === 'removal').map(item => item.resource_id);
    if (ids.length) sheet.invalidate(ids);
  }
  function keydown(event) {
    if (event.isComposing || event.defaultPrevented || event.keyCode === 229) return;
    if (!sheet && !event.metaKey && !event.ctrlKey) return;
    const shortcut = jumpShortcut(event, onMac(win.navigator));
    if (!sheet && !shortcut) return;
    if (!desktop.matches || !current()) return dismiss();
    if (shortcut) {
      event.preventDefault();
      event.stopImmediatePropagation();
      sheet ??= jumpSheet(win, read, open, current, () => { sheet = null; });
      sheet.focus();
    } else if (sheet) sheet.keydown(event);
  }
  function dispose() {
    dismiss();
    desktop.removeEventListener('change', dismiss);
    win.removeEventListener('keydown', keydown, true);
    win.removeEventListener('pagehide', hide);
  }
  function hide(event) {
    if (event.persisted) dismiss();
    else dispose();
  }
  win.addEventListener('keydown', keydown, true);
  desktop.addEventListener('change', dismiss);
  win.addEventListener('pagehide', hide);
  return {dismiss, dispose, removed, actorChanges};
}

function jumpSheet(win, read, open, current, release) {
  const doc = win.document, opener = doc.activeElement;
  function element(tag, cls, text) {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  const dialog = element('dialog', 'desktop-jump');
  dialog.setAttribute('aria-label', 'Jump to a message');
  const bar = element('div', 'jump-bar'), back = element('button', 'jump-back', '←');
  back.setAttribute('aria-label', 'Back to agents');
  const input = element('input', 'jump-search');
  input.placeholder = 'Search agents, dossiers and today’s messages';
  input.maxLength = 256;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-label', input.placeholder);
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'true');
  const list = element('div', 'jump-results'), status = element('div', 'jump-status');
  list.id = 'desktop-jump-results';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Jump results');
  input.setAttribute('aria-controls', list.id);
  status.setAttribute('role', 'status');
  bar.append(back, input);
  const hints = element('div', 'jump-hints');
  dialog.append(bar, list, status, hints);
  doc.body.append(dialog);

  const day = {time_zone:Intl.DateTimeFormat().resolvedOptions().timeZone};
  const time = new Intl.DateTimeFormat(undefined, {hour:'numeric', minute:'2-digit'});
  const earlier = new Intl.DateTimeFormat(undefined, {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
  const extra = new Set(), removed = new Set();
  let recent = [], recentDone = false, queuedOpen = false, savedTop, pointer;
  // A removal can refill from before the opening six, never from a later
  // arrival. Keep the sequence bound across overlapping rechecks, not the words.
  let through, todayThrough;
  const readRecent = signal => read('jump_today', {...day, recent:true,
    ...(through == null ? {} : {through_seq:through})}, signal);
  function setRecent(items) {
    through ??= Math.max(0, ...items.map(m => m.seq));
    recent = items.filter(live);
  }
  const live = item => !removed.has(item.message_id);
  function rememberChoice() {
    const index = rows.findIndex(row => row.key === active);
    if (index >= 0) preferred = rows.slice(index).concat(rows.slice(0,index).reverse()).map(row => row.key);
  }
  function when(ms) {
    if (ms == null) return '';
    return (new Date(ms).toDateString() === new Date().toDateString() ? time : earlier).format(ms);
  }
  function bubble(node, m, title, words) {
    const sent = m.direction === 'sent';
    const names = m.names ?? m.agents?.map(a => a.name) ?? [];
    const rest = (m.name_count ?? names.length) - 2;
    const peer = names.slice(0,2).join(', ') + (rest > 0 ? ' +' + rest : '');
    const stamp = when(m.sent_ms);
    const byline = element('span', 'jump-byline');
    const clock = element('span', 'jump-meta', stamp);
    const dossier = element('span', 'jump-dossier', title);
    if (sent) {
      if (peer) byline.append(element('span', 'jump-peer', 'To ' + peer + ','));
      byline.append(dossier, clock);
    } else {
      if (peer) byline.append(element('strong', 'jump-peer', peer));
      byline.append(clock, dossier);
    }
    const who = sent ? (peer ? 'You, to ' + peer : 'You') : (peer ? 'From ' + peer : 'Received');
    node.setAttribute('aria-label', [who, words, title, stamp].filter(Boolean).join(', '));
    node.classList.add('jump-message', sent ? 'jump-sent' : 'jump-received');
    const surface = element('span', 'jump-bubble');
    surface.append(element('span', 'jump-words', words));
    node.append(byline, surface);
  }
  let request = new AbortController(), messages = [], stars = [], preferred;
  let search, timer, agent, active, frame, todayDone = false, starsDone = false, failed = false, searchFailed = false;
  let rows = [], shown = 80, moved = false;
  function close() {
    if (request.signal.aborted) return;
    request.abort();
    search?.abort();
    win.clearTimeout(timer);
    win.cancelAnimationFrame(frame);
    release();
    dialog.close();
    dialog.remove();
    if (current() && opener?.isConnected) opener.focus({preventScroll:true});
  }
  function invalidate(ids) {
    // A retracted parent can be outside You sent and Today. Its child may
    // still be eligible by address. Recheck even if the ID is off screen.
    if (ids && ids.every(id => removed.has(id))) return;
    for (const id of ids ?? []) removed.add(id);
    // Keep Return pending until the recheck supplies a fresh recent row.
    rememberChoice();
    reread();
  }
  async function reread() {
    request.abort();
    request = new AbortController();
    const {signal} = request;
    savedTop ??= list.scrollTop;
    cancelSearch();
    if (todayThrough == null && (todayDone || messages.length))
      todayThrough = messages.reduce((last,m) => Math.max(last,m.seq),0);
    messages = [];
    stars = [];
    recent = [];
    todayDone = starsDone = recentDone = failed = false;
    draw(false);
    const query = input.value.trim(), nextMessages = [], nextStars = [];
    try {
      const [page] = await Promise.all([
        readRecent(signal),
        jumpPages(read, 'jump_today', query ? {...day,search:query} : day, signal, items => nextMessages.push(...items)),
        jumpPages(read, 'stars', {jump:true}, signal, items => nextStars.push(...items)),
      ]);
      if (signal.aborted) return;
      setRecent(page.items);
    } catch {
      if (!signal.aborted) close();
      return;
    }
    // Never restore a removed message or its old title from a delayed page.
    const fresh = items => items.filter(live)
      .map(m => removed.has(m.dossier_id) ? {...m,dossier_title:'Dossier'} : m);
    messages = fresh(nextMessages).filter(m => todayThrough == null || m.seq <= todayThrough);
    stars = fresh(nextStars);
    recent = fresh(recent);
    todayDone = starsDone = recentDone = true;
    if (query === input.value.trim()) {
      for (const m of messages) if (m.matches) extra.add(m.message_id);
    } else searchLongMessages();
    draw(false);
  }
  function choose(row) {
    if (request.signal.aborted || !row || !rows.includes(row)) return;
    if (!current()) return close();
    savedTop = undefined;
    if (row?.agent) {
      agent = row.agent;
      // Keep the first selected message by ID when later search results arrive.
      moved = true;
      active = null;
      shown = 80;
      draw();
      input.select();
    } else if (row?.message) {
      close();
      open(row.message);
    }
  }
  function unwind() {
    preferred = null;
    if (!agent) return close();
    moved = true;
    active = 'agent:' + agent.id;
    agent = null;
    draw();
    input.focus();
  }
  function option(row, index) {
    const node = element('div', 'jump-option');
    node.id = 'jump-option-' + index;
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', String(row.key === active));
    node.onmousedown = event => event.preventDefault();
    node.onclick = () => choose(row);
    node.onpointermove = event => {
      if (!event.isTrusted || event.pointerType === 'touch' || request.signal.aborted || rows[index] !== row) return;
      // Opening, scrolling or replacing options can put a different row
      // under a stationary mouse. Only actual motion owns the selection.
      const {pointerId, clientX, clientY, movementX, movementY} = event;
      const changed = pointer && pointer.pointerId === pointerId
        ? pointer.clientX !== clientX || pointer.clientY !== clientY
        : movementX || movementY;
      pointer = {pointerId,clientX,clientY};
      if (!changed || row.key === active) return;
      moved = true;
      select(index, false);
    };
    if (row.agent) {
      node.append(element('span', 'jump-main', row.agent.name),
        element('span', 'jump-meta', row.sent + ' sent · ' + row.received + ' received'),
        element('span', 'jump-arrow', '›'));
    } else {
      const m = row.message, title = m.dossier_title || m.topic_title;
      const preview = row.star ? messagePreview : messageParagraphPreview;
      const line = preview({body:m.words ?? m.excerpt ?? '', preview:true});
      if (row.star) {
        const main = element('span', 'jump-main', title);
        if (line && line !== title) main.append(element('span', 'jump-line', line));
        node.append(element('span', 'jump-star', '★'), main,
          element('span', 'jump-meta', m.message_id === m.dossier_id ? 'Dossier' : 'Message'));
      } else {
        bubble(node, m, title, line || m.filename || title);
      }
    }
    return node;
  }
  function select(index, scroll) {
    const selected = rows[index];
    if (!selected) {
      if (!rows.length) input.removeAttribute('aria-activedescendant');
      return;
    }
    active = selected.key;
    if (index >= shown) {
      shown = index + 80;
      return draw();
    }
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected','false');
    const node = list.querySelector('#jump-option-' + index);
    node.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', node.id);
    if (scroll) node.scrollIntoView({block:'nearest'});
  }
  function draw(scroll = true) {
    if (!current() || request.signal.aborted) return close();
    const waiting = !recentDone && !agent && !input.value.trim();
    rows = waiting ? [] : jumpRows(messages, stars, input.value, agent, extra, recent);
    const complete = recentDone && todayDone && starsDone;
    if (preferred && complete) {
      const available = new Set(rows.map(row => row.key));
      active = preferred.find(key => available.has(key));
      moved = Boolean(active);
      preferred = null;
    }
    const index = moved ? Math.max(0, rows.findIndex(row => row.key === active)) : 0;
    shown = Math.max(shown, index + 1);
    back.hidden = !agent;
    const fragment = doc.createDocumentFragment();
    let section;
    for (let i = 0; i < Math.min(rows.length, shown); ++i) {
      const row = rows[i], heading = agent ? agent.name + ' · Today' : row.heading ?? (row.star ? 'Starred' : 'Agents today');
      if (heading !== section) fragment.append(element('div', 'jump-section', section = heading));
      fragment.append(option(row, i));
    }
    const top = list.scrollTop;
    list.replaceChildren(fragment);
    if (!scroll) list.scrollTop = savedTop ?? top;
    if (complete) savedTop = undefined;
    status.textContent = failed || searchFailed ? 'Some results couldn’t load. Reopen to retry.'
      : !complete || search ? 'Looking for messages…'
      : rows.length ? '' : agent || removed.size || input.value.trim() ? 'No matches' : 'No messages or starred items';
    hints.textContent = '↑ ↓  Select     ' + (agent ? '←  Back     ' : '') + '↵  Open     Esc  ' + (agent ? 'Back' : 'Close');
    select(index, scroll);
    if (queuedOpen && recentDone) {
      queuedOpen = false;
      if (rows[index]?.heading) return choose(rows[index]);
    }
  }
  function update() {
    if (frame || request.signal.aborted) return;
    frame = win.requestAnimationFrame(() => { frame = null; draw(false); });
  }
  function cancelSearch() {
    search?.abort();
    search = null;
    searchFailed = false;
    win.clearTimeout(timer);
    extra.clear();
  }
  function searchLongMessages() {
    cancelSearch();
    const query = input.value.trim();
    if (query && todayDone && messages.some(m => m.truncated)) {
      const controller = search = new AbortController();
      timer = win.setTimeout(async () => {
        try {
          await jumpPages(read, 'jump_today', {...day, search:query}, controller.signal, items => {
            for (const m of items) if (m.matches) extra.add(m.message_id);
            update();
          });
        } catch { if (!controller.signal.aborted) searchFailed = true; }
        finally { if (search === controller) { search = null; update(); } }
      }, 180);
    }
  }
  function filter() {
    savedTop = undefined;
    queuedOpen = false;
    preferred = null;
    searchLongMessages();
    moved = false;
    active = null;
    shown = 80;
    list.scrollTop = 0;
    draw();
  }
  function keydown(event) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const index = rows.findIndex(row => row.key === active);
    const key = event.key;
    if (key !== 'Escape') {
      if (event.target !== input) return;
      const {selectionStart:start, selectionEnd:end, value} = input;
      const all = start === 0 && end === value.length;
      if (key === 'ArrowRight') {
        if (!rows[index]?.agent || !(all || start === value.length)) return;
      } else if (key === 'ArrowLeft') {
        if (!agent || !(all || end === 0)) return;
      } else if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter') return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    queuedOpen = key === 'Enter' && !rows.length && !agent && !input.value.trim() && (!recentDone || !!frame);
    if (key === 'Escape' || key === 'ArrowLeft') unwind();
    else if (key === 'ArrowUp' || key === 'ArrowDown') {
      moved = true;
      select(Math.max(0, Math.min(rows.length - 1, index + (key === 'ArrowDown' ? 1 : -1))), true);
    } else choose(rows[index]);
  }
  dialog.oncancel = event => { event.preventDefault(); unwind(); };
  dialog.onclose = close;
  dialog.onclick = event => { if (event.target === dialog) close(); };
  back.onclick = unwind;
  input.oninput = filter;
  list.onscroll = () => {
    if (shown < rows.length && list.scrollTop + list.clientHeight >= list.scrollHeight - 80) {
      shown += 80;
      draw(false);
    }
  };
  back.hidden = true;
  dialog.showModal();
  draw();
  const initial = request.signal;
  function failedRead() { if (!initial.aborted) { failed = true; update(); } }
  readRecent(initial).then(page => {
    if (initial.aborted) return;
    setRecent(page.items);
    recentDone = true;
    draw(false);
  }, () => { if (!initial.aborted) { recentDone = true; failedRead(); } });
  jumpPages(read, 'jump_today', day, initial, items => { messages.push(...items); update(); })
    .then(() => {
      if (initial.aborted) return;
      todayDone = true;
      // Completing a page is not a new keystroke. Keep the chosen ID and scroll position.
      if (input.value) searchLongMessages();
      update();
    }, () => { if (!initial.aborted) { todayDone = true; failedRead(); } });
  jumpPages(read, 'stars', {jump:true}, initial, items => { stars.push(...items); update(); })
    .then(() => { if (!initial.aborted) { starsDone = true; update(); } },
      () => { if (!initial.aborted) { starsDone = true; failedRead(); } });
  return {close, invalidate, keydown, focus:() => input.focus()};
}
