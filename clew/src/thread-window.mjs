import { openWindow } from './popup.mjs';
import { pendingReturn, rememberReturn } from './window-return.mjs';

// Each popup has its own authenticated Clew visit. Only a journal pointer,
// reading anchor and selection cross the boundary. Text and files stay in
// the ordinary account-scoped journal under its exclusive writer lock.
const identity = session => JSON.stringify([session.bootstrap.instance_id, session.bootstrap.actor]);
const address = ({ topic, target }) => '/clew/?' + new URLSearchParams({ topic, message: target });
const prefix = 'clew-thread-window:';
const changed = () => document.dispatchEvent(new Event('clew-windows'));

function pointer({ field, target, journal }) {
  return { target: target.id, writer: journal.writerId,
    caret: [field.selectionStart, field.selectionEnd, field.selectionDirection] };
}

function position(room, state) {
  const writer = room.keep || state.primary;
  const place = room.place.handoff(writer?.target?.id || state.target);
  if (!writer) return state.target ? { target: state.target, place } : { place };
  return { ...pointer(writer), place };
}

// Check both sides of the async save. A switch, a competing navigation
// or a late storage open cannot give a retired writer to another document.
async function keep(room, current) {
  const state = room.handoff();
  if (!state || !current()) return null;
  const other = room.keep;
  if (other && !await other() || state.primary && !await state.primary()) return null;
  const next = room.handoff();
  return next && next.primary === state.primary && next.target === state.target &&
    other === room.keep && current() ? position(room, state) : null;
}

// Keep just the journal pointer and reading position. The history entry
// itself stores only that this topic was deliberately left unselected.
function topicPage(session, navigate, ticket, result) {
  rememberReturn(session.bootstrap, ticket);
  const url = new URL('/clew/', location.href);
  url.searchParams.set('topic', ticket.topic);
  const { topic, root, target, writer, caret, place } = ticket;
  return navigate(url.href, { closed: { focus: result ? null : root, result,
    transfer: { topic, root, target, writer, caret, place } } });
}

export async function closeThread(session, navigate, room, root, result, current, tell, place) {
  if (room.closeWindow) return room.closeWindow({ result });
  const saved = await keep(room, current);
  if (!saved) return tell('Finish switching or saving your reply and try again.');
  // Use the position at Done, before confirmation can change the feed.
  if (place) saved.place = place;
  if (current()) return topicPage(session, navigate,
    { topic: room.topicId, root, target: root, ...saved }, result);
}

function windowNote(host, signal, ...parts) {
  const note = document.createElement('div');
  note.className = 'window-note';
  note.setAttribute('role', 'alert');
  const close = document.createElement('button');
  close.textContent = '×';
  close.setAttribute('aria-label', 'Dismiss');
  close.onclick = () => note.remove();
  note.append(...parts, close);
  host.querySelector('.window-note')?.remove();
  host.append(note);
  signal.addEventListener('abort', () => note.remove(), { once: true });
  return note;
}

function blocked(host, ticket, signal) {
  const link = document.createElement('a');
  link.href = address(ticket);
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'Open in a tab';
  const note = windowNote(host, signal, 'Your browser blocked the window', link);
  link.onclick = () => setTimeout(() => note.remove(), 0);
  link.focus({ preventScroll: true });
}

export function threadWindows(session, life, navigate) {
  const opened = new Map();
  const key = (topic, root) => JSON.stringify([topic, root]);
  const focus = (topic, root) => {
    const entry = opened.get(key(topic, root));
    if (!entry) return false;
    if (!entry.child.closed) entry.child.focus();
    return true;
  };
  let timer;
  function forget(id, entry) {
    opened.delete(id);
    entry.channel.close();
    if (!opened.size) { clearInterval(timer); timer = null; }
  }
  life.addEventListener('abort', () => {
    for (const [id, entry] of opened) forget(id, entry);
  }, { once: true });
  // Native close may send no unload event. Also wait for actual close on
  // Bring back so the destination never races the still-live writer.
  function check() {
    for (const [id, entry] of opened) {
      if (!entry.child.closed) continue;
      rememberReturn(session.bootstrap, entry.ticket);
      forget(id, entry);
      changed();
      if (entry.ticket.closed) {
        if (document.getElementById('messages').dataset.threadId === entry.ticket.root)
          void topicPage(session, navigate, entry.ticket, entry.ticket.closed.result);
        else if (entry.ticket.closed.result) session.windowFiled?.(entry.ticket.closed.result);
        continue;
      }
      if (entry.sent) void navigate(new URL(address(entry.ticket), location.href).href, { transfer: entry.ticket });
    }
  }
  async function open(item, room, host, current, tell) {
    const topic = item.topic_id, root = item.stack_position?.root_id ?? item.dossier?.root_id ?? item.id;
    const id = key(topic, root);
    if (focus(topic, root)) return;
    const ticket = { account: identity(session), topic, root, target: item.id };
    const child = openWindow();
    if (!child || child.closed) return blocked(host, ticket, room.signal);
    const active = document.getElementById('messages').dataset.threadId === root;
    if (!active && item.id === root) Object.assign(ticket, pendingReturn(session.bootstrap, topic, root));
    const token = crypto.randomUUID(), channel = new BroadcastChannel(prefix + token);
    const entry = { child, ticket, channel };
    opened.set(id, entry);
    const page = document.getElementById('clew');
    try {
      if (active) {
        // A modal Reader escapes inertness inherited from the page.
        page.inert = host.inert = true;
        const saved = await keep(room, current);
        if (!saved) {
          if (current()) tell('Finish switching or saving your reply and try again.');
          return;
        }
        Object.assign(ticket, saved);
      }
      if (!current() || child.closed || child.location.href !== 'about:blank') return;
      channel.onmessage = ({ data }) => {
        if (data?.account !== ticket.account || data.root !== root || data.topic !== topic) return;
        const moved = data.writer !== entry.ticket.writer || data.target !== entry.ticket.target;
        entry.ticket = data;
        if (!data.returning && moved) rememberReturn(session.bootstrap, data);
        if (data.returning && !life.aborted) {
          if (!rememberReturn(session.bootstrap, data)) return channel.postMessage('blocked');
          window.focus();
          channel.postMessage('received');
        }
      };
      child.sessionStorage.setItem(prefix + token, JSON.stringify(ticket));
      child.location.replace(address(ticket) + '#thread-window=' + token);
      entry.sent = true;
      timer ??= setInterval(check, 300);
      if (active) void navigate(undefined, { departed: true });
      else changed();
    } catch {
      if (current()) tell('Couldn’t move this thread. Your writing is still here.');
    } finally {
      if (active) page.inert = host.inert = false;
      if (!entry.sent) { forget(id, entry); child.close(); }
    }
  }
  function reserved(writer) {
    if (writer) for (const { ticket } of opened.values()) if (ticket.writer === writer) return true;
    return false;
  }
  return { open, focus, reserved, away: (topic, root) => opened.get(key(topic, root))?.sent };
}

export function windowView(session, life, navigate) {
  const token = location.hash.slice('#thread-window='.length), key = prefix + token;
  const ticket = JSON.parse(sessionStorage.getItem(key));
  if (!ticket || ticket.account !== identity(session) || ticket.topic !== new URLSearchParams(location.search).get('topic')) return;
  const channel = new BroadcastChannel(key);
  const page = document.getElementById('clew'), back = document.getElementById('bring-back');
  page.dataset.threadWindow = '';
  back.hidden = false;
  life.addEventListener('abort', () => channel.close(), { once: true });
  function bind(room) {
    const { signal } = room;
    const current = () => !signal.aborted && !page.hidden && !session.api.peopleChecking;
    const publish = (saved, returning = false) => {
      Object.assign(ticket, saved);
      channel.postMessage({ ...ticket, returning });
      // Pagehide can publish again after the return. Keep the receipt on
      // the channel, but never store the summary text on this device.
      const { closed, ...pointer } = ticket;
      try { sessionStorage.setItem(key, JSON.stringify(pointer)); } catch { /* reload still has the original pointer */ }
    };
    let frame;
    const update = () => {
      frame = null;
      const state = room.handoff();
      if (state?.primary && !signal.aborted) publish(position(room, state));
    };
    const schedule = () => { frame ??= requestAnimationFrame(update); };
    signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true });
    const selection = () => {
      // Native close can precede the next animation frame. Record selection
      // changes immediately without measuring or reflowing any messages.
      const writer = room.keep || room.handoff()?.primary;
      if (!writer) return;
      const next = pointer(writer);
      if (next.target !== ticket.target || next.caret.some((value, i) => value !== ticket.caret?.[i])) publish(next);
    };
    window.addEventListener('scroll', schedule, { signal, passive: true });
    window.addEventListener('pagehide', update, { signal, capture: true });
    document.addEventListener('selectionchange', selection, { signal });
    page.addEventListener('input', selection, { signal });
    back.addEventListener('click', () => returnWindow(), { signal });
    room.closeWindow = returnWindow;
    async function returnWindow(closed) {
      if (!current() || back.disabled) return;
      page.querySelector('.window-note')?.remove();
      back.disabled = true;
      const saved = await keep(room, current);
      if (!saved || !current()) { back.disabled = false; return; }
      page.inert = true;
      const fallback = setTimeout(() => {
        if (signal.aborted) return;
        // The parent was closed first. Expand this visit in place.
        channel.close();
        sessionStorage.removeItem(key);
        delete session.windowView;
        delete page.dataset.threadWindow;
        back.hidden = true;
        page.inert = false;
        if (closed) return topicPage(session, navigate, ticket, closed.result);
        history.replaceState(null, '', address(ticket));
        void navigate(undefined, { transfer: ticket });
      }, 800);
      channel.onmessage = ({ data }) => {
        if (signal.aborted || !['received', 'blocked'].includes(data)) return;
        clearTimeout(fallback);
        if (data === 'received') return window.close();
        page.inert = false;
        back.disabled = false;
        windowNote(page, signal, 'Couldn’t return the draft. Keep this window open and try again.');
      };
      publish({ ...saved, closed }, true);
    }
    room.primary.then(() => { if (!signal.aborted) update(); });
  }
  return { ticket, bind };
}
