import { commandLetter, onMac } from './writing-input.mjs';
import { messagePreview } from './message-preview.mjs';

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
export function jumpRows(messages, stars, text, agent, extra = new Set()) {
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
  return agents.concat(stars.filter(m => visible(m) && (matches(m.dossier_title) || matches(m.excerpt)))
    .sort((a,b) => b.star - a.star).map(message => ({key:'star:' + message.message_id, message, star:true})));
}

export function installDesktopJump({win, current, read, open}) {
  const desktop = win.matchMedia('(min-width: 761px) and (pointer: fine)');
  let sheet;
  function dismiss() { sheet?.close(); }
  function removed(id) { sheet?.removed(id); }
  function actorChanges(items) {
    if (!sheet) return;
    if (!items) return dismiss();
    for (const item of items) if (item.resource_kind === 'removal') removed(item.resource_id);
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
  const request = new AbortController(), messages = [], stars = [], extra = new Set();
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
  function removed(id) {
    // A pending page can still supply a removed message or its dossier title.
    // Discard the entire snapshot before that response can paint.
    const affected = m => m.message_id === id || m.dossier_id === id;
    if (!todayDone || !starsDone || messages.some(affected) || stars.some(affected)) close();
  }
  function choose(row) {
    if (request.signal.aborted) return;
    if (!current()) return close();
    if (row?.agent) {
      agent = row.agent;
      moved = false;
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
    if (row.agent) {
      node.append(element('span', 'jump-main', row.agent.name),
        element('span', 'jump-meta', row.sent + ' sent · ' + row.received + ' received'),
        element('span', 'jump-arrow', '›'));
    } else {
      const m = row.message, title = m.dossier_title || m.topic_title;
      const line = messagePreview({body:m.words ?? m.excerpt ?? '', preview:true});
      const main = element('span', 'jump-main', title);
      if (line && line !== title) main.append(element('span', 'jump-line', line));
      if (row.star) node.append(element('span', 'jump-star', '★'));
      node.append(main, element('span', 'jump-meta', row.star ? (m.message_id === m.dossier_id ? 'Dossier' : 'Message')
        : (m.direction === 'sent' ? 'Sent' : 'Received') + ' · ' + time.format(m.sent_ms)));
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
    rows = jumpRows(messages, stars, input.value, agent, extra);
    const index = moved ? Math.max(0, rows.findIndex(row => row.key === active)) : 0;
    shown = Math.max(shown, index + 1);
    back.hidden = !agent;
    const fragment = doc.createDocumentFragment();
    let section;
    for (let i = 0; i < Math.min(rows.length, shown); ++i) {
      const row = rows[i], heading = agent ? agent.name + ' · Today' : row.star ? 'Starred' : 'Today';
      if (heading !== section) fragment.append(element('div', 'jump-section', section = heading));
      fragment.append(option(row, i));
    }
    const top = list.scrollTop;
    list.replaceChildren(fragment);
    if (!scroll) list.scrollTop = top;
    status.textContent = failed || searchFailed ? 'Some results couldn’t load. Reopen to retry.'
      : !todayDone || !starsDone || search ? 'Looking for messages…'
      : rows.length ? '' : input.value.trim() ? 'No matches' : 'No exchanges today or starred items';
    hints.textContent = '↑ ↓  Select     ' + (agent ? '←  Back     ' : '') + '↵  Open     Esc  ' + (agent ? 'Back' : 'Close');
    select(index, scroll);
  }
  function update() {
    if (frame || request.signal.aborted) return;
    frame = win.requestAnimationFrame(() => { frame = null; draw(false); });
  }
  function failedRead() { failed = true; update(); }
  function searchLongMessages() {
    search?.abort();
    search = null;
    searchFailed = false;
    win.clearTimeout(timer);
    extra.clear();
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
  jumpPages(read, 'jump_today', day, request.signal, items => { messages.push(...items); update(); })
    .then(() => {
      if (request.signal.aborted) return;
      todayDone = true;
      // Completing a page is not a new keystroke. Keep the chosen ID and scroll position.
      if (input.value) searchLongMessages();
      update();
    }, failedRead);
  jumpPages(read, 'stars', {jump:true}, request.signal, items => { stars.push(...items); update(); })
    .then(() => { starsDone = true; update(); }, failedRead);
  return {close, removed, keydown, focus:() => input.focus()};
}
