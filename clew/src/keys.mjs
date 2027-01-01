import { keyAction } from '../../web/pane-keys.mjs';

// Use the rendered rows. No topic opening, history read or write is tied to
// focus. Links keep their native Return and the page's guarded click path.
const topics = '#outline a[data-topic-id]';
const card = '#messages > .message-card[data-id]';
const messages = card + ', #messages > button.history-gap, #messages > button.stack-run, #summary > a, #topic-list a, #topic-list button';
const threads = '#threads a[data-thread-id], #day-list a[data-thread-id], #latest a';
const columns = [topics, messages, threads];

function shown(node) {
  return node && !node.closest('[hidden], [inert], [aria-hidden="true"], :disabled') &&
    node.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && node.getClientRects().length;
}

function move(node) {
  if (!shown(node)) return false;
  if (node.matches(card) && !node.hasAttribute('tabindex')) node.tabIndex = -1;
  node.focus({ preventScroll: true });
  if (node.ownerDocument.activeElement !== node) return false;
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  return true;
}

function step(rows, at, action) {
  const backward = action === 'up' || action === 'last';
  const index = rows.indexOf(at);
  let i = index + (backward ? -1 : 1);
  if (index < 0 || action === 'first' || action === 'last') i = backward ? rows.length - 1 : 0;
  for (; i >= 0 && i < rows.length; i += backward ? -1 : 1) {
    if (shown(rows[i])) return rows[i];
  }
}

// An outcome tree and a thread's Done action have separate owners. Do
// not consume their shortcuts until the owner can act on this exact row.
export function paneCommand(action, row, page, { navigate, openAll, foldAll, finishThread } = {}) {
  if (row.matches(topics)) {
    if (action === 'open-all' && openAll) return () => openAll(row);
    if (action === 'fold-all' && foldAll) return () => foldAll(row);
    if (action === 'write') {
      const button = page.querySelector('#new-thread');
      if (!button || button.disabled || button.hidden) return;
      if (row.dataset.topicId === page.dataset.topic) return () => button.click();
      if (navigate) return () => navigate(row.href, { write: true });
    }
  }
  if (action === 'open-all' && row.matches(card) && finishThread) {
    const id = row.parentElement.dataset.threadId;
    if (id) return () => finishThread(id);
  }
}

export function threadKey(event) {
  if (!event.metaKey || event.altKey || event.shiftKey && event.ctrlKey) return;
  if (event.key === 'ArrowRight') return event.shiftKey ? 'mark-done' : event.ctrlKey ? 'aside' : 'close-thread';
  if (event.ctrlKey || event.shiftKey) return;
  if (event.key === 'Backspace') return 'trash';
  if (event.key.toLowerCase() === 'z') return 'undo';
}

export function mountThreadKeys(page, signal, { current, finishThread, undoThread }) {
  const doc = page.ownerDocument;
  doc.addEventListener('keydown', event => {
    const key = threadKey(event);
    if (!key || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !current() ||
        page.hasAttribute('data-new-thread') || doc.querySelector('[role=menu]:not([hidden]), dialog[open], [aria-modal=true]:not([hidden])') ||
        doc.getElementById('messages').inert || page.inert ||
        doc.documentElement.matches('.show-team, .show-knowledge, .show-pins, .show-threads, .show-settings') ||
        event.target.closest('input, textarea, select, [contenteditable], [role=textbox], #outline, #reply')) return;
    if (key === 'undo') {
      const run = undoThread();
      if (!run) return;
      event.preventDefault();
      if (!event.repeat) run();
      return;
    }
    const source = event.target.closest('a[data-thread-id]');
    const id = source?.dataset.threadId || doc.getElementById('messages').dataset.threadId;
    if (!id || !source && page.hasAttribute('data-away')) return;
    event.preventDefault();
    if (!event.repeat) finishThread(id, key, source);
  }, { signal, capture: true });
}

export function mountKeys(page, signal, actions) {
  const doc = page.ownerDocument;
  let lastMessage, lastThread, waiting;
  const overview = doc.getElementById('all-threads');
  overview.addEventListener('toggle', () => { waiting = null; }, { signal });
  overview.addEventListener('threads-ready', () => {
    const target = waiting;
    waiting = null;
    if (!target || overview.hidden || doc.activeElement !== target) return;
    const next = enter(threads);
    if (move(next)) remember(next);
  }, { signal });
  function remember(row) {
    if (row.matches(card)) lastMessage = row.dataset.id;
    if (row.matches(threads)) lastThread = row.dataset.threadId;
  }

  function enter(selector) {
    actions?.reveal?.(page.querySelector(selector));
    const rows = Array.from(page.querySelectorAll(selector));
    if (selector === topics) {
      return rows.find(row => row.getAttribute('aria-current') === 'page' && shown(row)) ?? rows.find(shown);
    }
    if (selector === threads) {
      return rows.find(row => row.dataset.threadId === lastThread && shown(row)) ?? rows.find(shown);
    }
    return rows.find(row => row.matches('.lit') && shown(row)) ??
      rows.find(row => lastMessage && row.dataset.id === lastMessage && shown(row)) ??
      rows.find(row => row.classList.contains('unread') && shown(row)) ??
      rows.find(row => {
        if (!shown(row)) return false;
        const rect = row.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < doc.documentElement.clientHeight;
      }) ?? rows.find(shown);
  }

  doc.addEventListener('keydown', event => {
    const action = keyAction(event);
    if (!action || event.keyCode === 229 || page.hidden || event.getModifierState?.('AltGraph')) return;
    const at = doc.activeElement;
    if (!at || at !== event.target || at.isContentEditable ||
        at.closest('[role="textbox"], [contenteditable], #reply') ||
        doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
    const onPage = at === doc.body || at === page || at.id === 'topic-title';
    const row = at.matches('.message-link') ? at.closest('.message-card') : at;
    if (!onPage && (!page.contains(row) || !shown(row))) return;
    const column = onPage ? 1 : columns.findIndex(selector => row.matches(selector));
    if (column < 0) return;
    if (action === 'write' || action === 'open-all' || action === 'fold-all') {
      const run = paneCommand(action, at, page, actions);
      if (run) {
        event.preventDefault();
        if (!event.repeat) run();
      }
      return;
    }
    let next;
    if (action === 'left' || action === 'right') {
      const list = row.closest('#all-threads');
      if (list && action === 'left') {
        event.preventDefault();
        remember(row);
        list.addEventListener('toggle', () => move(enter(messages)), { once: true, signal });
        list.dispatchEvent(new Event('dismiss'));
        return;
      }
      const dir = action === 'left' ? -1 : 1;
      for (let i = column + dir; columns[i] && !next; i += dir) next = enter(columns[i]);
      // A cold phone gesture may have opened the list before its rows arrive.
      if (!next && dir === 1 && overview.hasAttribute('aria-busy') && doc.activeElement.id === 'back-to-thread') {
        event.preventDefault();
        remember(row);
        waiting = doc.activeElement;
        return;
      }
    } else if (['up', 'down', 'first', 'last'].includes(action)) {
      const selector = columns[column];
      if (onPage && (action === 'up' || action === 'down')) {
        const lit = page.querySelector(card + '.lit');
        next = shown(lit) ? step(Array.from(page.querySelectorAll(selector)), lit, action) ?? lit : enter(selector);
      } else next = step(Array.from(page.querySelectorAll(selector)), row, action);
      if (onPage && !next) next = enter(topics);
    }
    if (!next || !move(next)) return;
    event.preventDefault();
    remember(row);
    remember(next);
  }, { signal });
}
