import { keyAction, writing } from '../../web/pane-keys.mjs';

// Use the rendered rows. No topic opening, history read or write is tied to
// focus. Links keep their native Return and the page's guarded click path.
const topics = '#outline a[data-topic-id]';
const outline = topics + ', #outline button[data-folder], #outline button[data-more], #more-topics';
const card = '#messages > .message-card[data-id]';
const messages = card + ', #messages > button.history-gap, #messages > button.stack-run, #summary > a, #topic-list a, #topic-list button';
const threads = '#threads a[data-thread-id], #day-list a[data-thread-id], #latest a';
const columns = [outline, messages, threads];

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
    if (selector === outline) {
      const from = doc.activeElement;
      return rows.find(row => row.getAttribute('aria-current') === 'page' && shown(row)) ??
        actions?.topicFolder?.(() => {
          if (!signal.aborted && doc.activeElement === from && move(enter(outline))) remember(from);
        }) ?? rows.find(shown);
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
    // A held Return must not load another page or open the link that
    // replaces More topics. The initial press still activates it natively.
    const repeatReturn = event.repeat && event.key === 'Enter' && !event.isComposing && !event.defaultPrevented &&
      !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !writing(event.target);
    if ((!action && !repeatReturn) || event.keyCode === 229 || page.hidden || event.getModifierState?.('AltGraph')) return;
    const at = doc.activeElement;
    if (!at || at !== event.target || at.isContentEditable ||
        at.closest('[role="textbox"], [contenteditable], #reply') ||
        doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
    const onPage = at === doc.body || at === page || at.id === 'topic-title';
    const row = at.matches('.message-link') ? at.closest('.message-card') : at;
    if (!onPage && (!page.contains(row) || !shown(row))) return;
    const column = onPage ? 1 : columns.findIndex(selector => row.matches(selector));
    if (column < 0) return;
    if (repeatReturn) {
      if (column === 0) event.preventDefault();
      return;
    }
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
      if (column === 0 && (action === 'left' || !row.matches(topics))) {
        event.preventDefault();
        const { folder, parentFolder } = row.dataset;
        const left = action === 'left';
        const expanded = row.getAttribute('aria-expanded') === 'true';
        if (folder && (left ? expanded : !expanded)) row.click();
        else if (left ? parentFolder : folder) {
          const rows = Array.from(page.querySelectorAll(outline));
          move(rows.find(child => (left ? child.dataset.folder === parentFolder :
            child.dataset.parentFolder === folder) && shown(child)));
        }
        return;
      }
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
      if (onPage && !next) next = enter(outline);
    }
    if (next === false) return event.preventDefault(); // waiting for the selected home
    if (!next || !move(next)) return;
    event.preventDefault();
    remember(row);
    remember(next);
  }, { signal });
}
