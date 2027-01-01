import { pieceFailed } from './recovery.mjs';
import { fileDossierKey } from '../../web/pane-keys.mjs';
import { rails, threadId } from './menu-targets.mjs';
import { reactionChips } from './reaction-chips.mjs';

// Listen immediately and keep the latest view while the menu code loads.
// Only the current visit and the original target may consume an early press.
let ready;
export const loadMenus = () => import('./menus.mjs');
export function mountMenus(page, signal, session, actions) {
  const doc = page.ownerDocument, win = doc.defaultView;
  const current = () => !signal.aborted && !session.api.peopleChecking && !page.hidden;
  const initial = reactionChips(doc, session.bootstrap.actor);
  let live, loading, pending, lit, messages, tools, topics;
  function mount(module) {
    ready = module;
    if (signal.aborted) return;
    live = module.mountMenus(page, signal, session, actions);
    if (messages) live.messages(messages, tools);
    if (topics) live.topics(topics);
    const press = pending;
    pending = null;
    if (current() && !doc.hidden) {
      if (lit?.isConnected) live.light(lit);
      if (press) press();
    }
    lit = messages = topics = tools = null;
  }
  let intended, onTopics;
  function start() {
    if (live || loading || signal.aborted) return;
    if (ready) return mount(ready);
    loading = loadMenus().then(mount, () => {
      if (pending && current()) pieceFailed('Menu', signal, intended);
      loading = pending = intended = null;
    });
  }
  function open(event, key) {
    if (live) return live.invoke(event, key);
    if (!current() || event.defaultPrevented || doc.querySelector('dialog[open]')) return;
    const { target, type, clientX, clientY } = event;
    const rail = target.closest(rails), card = target.closest('.message-card');
    if (!rail && !card) return;
    const identity = () => card?.dataset.id ?? rail?.dataset.topicId ?? threadId(rail);
    intended = { id: identity(), rail: rail?.id, topic: rail?.dataset.topicId, thread: rail?.dataset.threadId };
    if (key === 'reader' && card) intended.name = 'Reader';
    const id = identity(), revision = messages?.get(id)?.revision;
    if (!id) return;
    event.preventDefault();
    pending = () => {
      if (!target.isConnected || !page.contains(target) || target.closest('[hidden], [inert]') ||
          identity() !== id || messages?.get(id)?.revision !== revision ||
          type === 'keydown' && target !== doc.activeElement) return;
      live.invoke({ target, type, clientX, clientY, preventDefault() {} }, key);
    };
    start();
  }
  function dismiss() {
    cancelHold();
    onTopics = pending = lit = null;
    live?.dismiss();
  }
  // Escape, a different press or a new editing gesture supersedes the request.
  const forget = () => { onTopics = pending = null; };
  for (const type of ['pointerdown', 'keydown', 'input']) doc.addEventListener(type, forget, { signal, capture: true });
  function finish(id, key, source) {
    if (!id || !current()) return;
    const row = actions.threadRows.get(source);
    if (live) return live.finish(id, key, source, row);
    const prior = messages?.get(id);
    intended = { id };
    const focus = selected();
    pending = () => {
      if (selected() === focus && (key === 'close-thread' || messages?.get(id) === prior)) live.finish(id, key, source, row);
    };
    start();
  }
  const selected = () => doc.getElementById('messages').dataset.threadId;
  doc.getElementById('close-thread').addEventListener('click', () => finish(selected(), 'close-thread'), { signal });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' || !event.metaKey || event.altKey || event.ctrlKey && event.shiftKey ||
        event.defaultPrevented || event.isComposing || event.keyCode === 229 || !current() || doc.querySelector('[role=menu]:not([hidden])') ||
        page.hasAttribute('data-new-thread') || doc.querySelector('dialog[open], [aria-modal=true]:not([hidden])') ||
        doc.documentElement.matches('.show-team, .show-knowledge, .show-threads') ||
        event.target.closest('input, textarea, select, [contenteditable], [role=textbox], #outline, #reply')) return;
    const source = event.target.closest('a[data-thread-id]');
    const id = source?.dataset.threadId || selected();
    if (!id) return;
    event.preventDefault();
    if (!event.repeat) finish(id, event.shiftKey ? 'mark-done' : event.ctrlKey ? 'aside' : 'close-thread', source);
  }, { signal, capture: true });
  const hover = win.matchMedia('(hover: hover) and (pointer: fine)');
  page.addEventListener('pointermove', event => {
    if (!live && hover.matches && event.pointerType !== 'touch' && !event.buttons) {
      lit = event.target.closest('.message-card');
      if (lit) start();
    }
  }, { signal });
  page.addEventListener('pointerleave', () => { lit = null; }, { signal });
  page.addEventListener('focusin', event => {
    if (!live) {
      lit = event.target.matches('.message-card') ? event.target : null;
      if (lit) start();
    }
  }, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden && !live) dismiss(); }, { signal });
  signal.addEventListener('abort', () => { cancelHold(); pending = lit = null; }, { once: true });
  page.addEventListener('click', event => {
    if (live || event.defaultPrevented || !current()) return;
    const chip = event.target.closest('.message-reactions button');
    if (!chip || chip.getAttribute('aria-disabled') === 'true') return;
    const card = chip.closest('.message-card'), id = card.dataset.id;
    intended = { id };
    const item = messages?.get(id), pressed = chip.getAttribute('aria-pressed'), emoji = chip.dataset.emoji;
    if (!item) return;
    event.preventDefault();
    pending = () => {
      const next = messages?.get(id);
      if (next?.revision === item.revision && next.reactions?.version === item.reactions?.version &&
          chip.isConnected && page.contains(chip) && card.dataset.id === id && chip.dataset.emoji === emoji &&
          chip.getAttribute('aria-pressed') === pressed && !chip.closest('[hidden], [inert]')) chip.click();
    };
    start();
  }, { signal });
  const narrow = win.matchMedia('(max-width: 760px)');
  const desktop = win.matchMedia('(min-width: 1200px)');
  let hold, held;
  function cancelHold() {
    if (hold) win.clearTimeout(hold.timer);
    hold = null;
  }
  page.addEventListener('pointerdown', event => {
    cancelHold();
    held = null;
    const row = event.target.closest(rails);
    if (!narrow.matches || !row || row.id === 'thread-title' || row.id === 'window-actions' || !event.isPrimary || event.button) return;
    const timer = win.setTimeout(() => {
      cancelHold();
      if (!current() || !row.isConnected || !narrow.matches) return;
      held = row;
      open(event);
    }, 460);
    hold = { timer, x: event.clientX, y: event.clientY };
  }, { signal });
  doc.addEventListener('pointermove', event => {
    if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 8) cancelHold();
  }, { signal, passive: true });
  for (const type of ['pointerup', 'pointercancel', 'scroll']) doc.addEventListener(type, cancelHold, { signal, capture: true });
  page.addEventListener('click', event => {
    if (held?.contains(event.target) && event.detail) {
      held = null;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const rail = event.target.closest(rails);
    if (rail?.id === 'held-more' || rail?.id === 'window-actions') return open(event);
    if (!rail || !event.detail || (narrow.matches && rail.id !== 'thread-title')) return;
    // The open topic reserves the last 18px of its label for the menu.
    const inline = desktop.matches && rail.matches('#outline [aria-current]:not([data-conversation])');
    const right = (inline ? rail.firstChild : rail).getBoundingClientRect().right;
    if (event.clientX >= right - (rail.id === 'thread-title' ? 44 : 18) && event.clientX < right) open(event);
  }, { signal, capture: true });
  // WebKit selects the word under a secondary press before contextmenu.
  // Respect an earlier selection, and leave native link and text tools alone.
  let secondary;
  page.addEventListener('pointerdown', event => {
    secondary = event.button === 2 && doc.getSelection()?.isCollapsed ? event.target : null;
  }, { signal });
  page.addEventListener('contextmenu', event => {
    if (held?.contains(event.target)) return event.preventDefault();
    cancelHold();
    const picked = secondary === event.target;
    secondary = null;
    if (!picked && doc.getSelection()?.isCollapsed === false || event.target.closest('input, textarea, select, [contenteditable], .message-words a, .message-link, .md-code, .md-pre')) return;
    open(event);
    if (picked && event.defaultPrevented) doc.getSelection()?.removeAllRanges();
  }, { signal });
  page.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || doc.getSelection()?.isCollapsed === false) return;
    const node = event.target;
    if (!node.matches(rails + ', .message-actions, .message-card') || node !== doc.activeElement) return;
    if (!event.altKey && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return open(event);
    if (node.id === 'thread-title' && (event.key === 'Enter' || event.key === ' ')) return open(event);
    if (!node.matches('.message-card') || event.shiftKey) return;
    if (fileDossierKey(event)) return open(event, 'wiki');
    if (event.altKey) return;
    if (event.key === 'Enter' || event.key.toLowerCase() === 'r') open(event, 'reply');
    if (event.key === ' ') open(event, 'reader');
  }, { signal });
  page.addEventListener('keydown', event => {
    if (live || event.key !== 'Tab' || event.shiftKey || event.defaultPrevented || !current() ||
        !event.target.matches('.message-card')) return;
    const card = event.target, id = card.dataset.id;
    intended = { id };
    event.preventDefault();
    pending = () => {
      if (doc.activeElement !== card || card.dataset.id !== id) return;
      live.light(card);
      card.querySelector('.message-bar button:enabled')?.focus();
    };
    start();
  }, { signal });
  if (ready) mount(ready);
  return {
    start, dismiss,
    resume(piece, card, waitForTopics = true) {
      const target = piece.rail || piece.topic || piece.thread ? [...doc.querySelectorAll(rails)].find(node =>
        piece.rail ? node.id === piece.rail : piece.topic ? node.dataset.topicId === piece.topic :
          node.dataset.threadId === piece.thread) : card;
      if (!target && piece.topic && waitForTopics) {
        // The outline can arrive a paint later than the reading column.
        onTopics = () => this.resume(piece, card, false);
      }
      if (!target) return;
      const show = () => {
        if (!current() || !target.isConnected) return;
        if (piece.name === 'Reactions') {
          live.light(target);
          target.querySelector('[data-action=react]:enabled')?.click();
        } else live.invoke({ target, type: 'keydown', preventDefault() {} });
      };
      if (live) show();
      else { intended = piece; pending = show; start(); }
    },
    more(event, card) {
      if (live) return live.more(event, card);
      if (!current() || event.defaultPrevented) return;
      const { target, currentTarget, type, clientX, clientY } = event;
      const id = card.dataset.id, revision = messages?.get(id)?.revision;
      event.preventDefault();
      intended = { id };
      pending = () => {
        if (currentTarget.isConnected && card.isConnected && card.dataset.id === id &&
            messages?.get(id)?.revision === revision) {
          live.more({ target, currentTarget, type, clientX, clientY, preventDefault() {} }, card);
        }
      };
      start();
    },
    get open() { return !!pending || !!live?.open; },
    light(card) {
      if (live) live.light(card);
      else { lit = card; if (card) start(); }
    },
    controls(card, item) {
      if (live) live.controls(card, item);
      else initial.chips(card, item);
    },
    topics(rows) {
      if (live) live.topics(rows);
      else topics = rows;
      if (onTopics && rows.length) queueMicrotask(() => {
        if (current()) onTopics?.();
        onTopics = null;
      });
    },
    messages(rows, handlers) {
      if (live) live.messages(rows, handlers);
      else { messages = rows; tools = handlers; }
    },
  };
}
