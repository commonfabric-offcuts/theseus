import { pieceFailed } from './recovery.mjs';
import { fileDossierKey } from '../../web/pane-keys.mjs';
import { rails, threadId } from './menu-targets.mjs';
import { menuNote } from './menu-recovery.mjs';
import { reactionChips } from './reaction-chips.mjs';

// Listen immediately and keep the latest view while the menu code loads.
// Only the current visit and the original target may consume an early press.
let ready, retryNumber = 0;
export function loadMenus() {
  // A cached failure or stalled module cannot be retried at the same URL.
  // Resolve against this build's app, never a newer release.
  if (ready) return Promise.resolve(ready);
  if (!retryNumber) return import('./menus.mjs');
  const url = new URL('./menus.mjs', import.meta.url);
  url.searchParams.set('again', retryNumber);
  return import(url.href);
}
export function mountMenus(page, signal, session, actions) {
  const doc = page.ownerDocument, win = doc.defaultView;
  page.toggleAttribute('data-inline-rename', Boolean(actions.renamePlace));
  const current = () => !signal.aborted && !session.api.peopleChecking && !page.hidden;
  const initial = reactionChips(doc, session.bootstrap.actor);
  let live, loading, pending, lit, messages, tools, topics, point;
  // Reader notices sit behind the phone panels. Keep action failures visible
  // above either rail, including when no messages were loaded on this visit.
  let notice, until;
  function clearNotice() {
    win.clearTimeout(until);
    notice?.remove();
  }
  function explain(text) {
    clearNotice();
    if (signal.aborted || page.hidden) return;
    notice ??= doc.createElement('div');
    notice.className = 'fold-note action-notice';
    notice.setAttribute('role', 'status');
    notice.textContent = text;
    doc.body.append(notice);
    until = win.setTimeout(clearNotice, 4000);
  }
  // The budget starts at the press, even if a speculative import is already
  // running. Keep no live press after a timeout, only an explicit retry.
  let opening, deadline, note, returnFocus;
  function forget() {
    point = null;
    win.clearTimeout(opening);
    win.clearTimeout(deadline);
    note?.remove();
    pending?.controller?.abort();
    if (pending) lit = null;
    note = pending = returnFocus = null;
  }
  function failed() {
    const press = pending;
    forget();
    if (!press?.read) {
      if (!ready) retryNumber++;
      loading?.abort();
      loading = live = null;
    }
    if (!press || signal.aborted || page.hidden || doc.hidden) return;
    const { anchor, point, invoke, retryable, retried, read, keyboard, intended } = press;
    const retry = retryable && !retried ? () => {
      returnFocus?.focus({ preventScroll: true });
      request(anchor, invoke, { point, retryable, retried: true, read, keyboard, intended });
    } : null;
    note = menuNote(anchor, point, true, retry, actions.keepDraft);
    if (retry && keyboard && keyboard === doc.activeElement) {
      returnFocus = keyboard;
      note.querySelector('button').focus({ preventScroll: true });
    }
  }
  function request(anchor, invoke, { point, retryable, retried, read, keyboard, intended, expires = win.performance.now() + 5000 } = {}) {
    forget();
    if (!current()) return explain('Checking your access. Try again shortly.');
    if (!anchor.isConnected) return explain('The list changed. Open actions again.');
    const press = pending = { anchor, invoke, point, retryable, retried, read, keyboard, intended, expires };
    press.origin = anchor.getBoundingClientRect();
    const left = expires - win.performance.now();
    opening = win.setTimeout(() => { note = menuNote(anchor, point, false); }, Math.max(0, left - 4000));
    deadline = win.setTimeout(failed, Math.max(0, left));
    if (!read) return start();
    // Missing thread openers share the original press's budget, retry and
    // cancellation rules. Never tear down a working menu module on read failure.
    press.controller = new AbortController();
    void read(press.controller.signal).then(item => {
      if (pending !== press) return;
      if (win.performance.now() >= expires) return failed();
      forget();
      if (current() && !doc.hidden) invoke(press, item);
    }, () => { if (pending === press) failed(); });
  }
  function start() {
    if (live || loading || note && !pending || signal.aborted) return;
    const attempt = loading = new AbortController();
    function mount(module) {
      if (loading !== attempt || signal.aborted) return;
      ready = module;
      if (pending && win.performance.now() >= pending.expires) return failed();
      try {
        const scope = AbortSignal.any([signal, attempt.signal]);
        live = module.mountMenus(page, scope, session, { ...actions, explain, request });
        if (messages) live.messages(messages, tools);
        if (topics) live.topics(topics);
        if (current() && !doc.hidden && lit?.isConnected && !pending) {
          live.light(lit);
          if (point && hover.matches && lit.contains(point.target) &&
              doc.elementFromPoint(point.clientX, point.clientY) === point.target) live.point(point);
        }
      } catch {
        return failed();
      }
      // The main thread may have been busy during mount. A queued timer
      // alone cannot enforce the deadline before the next paint.
      const press = pending;
      if (press && win.performance.now() >= press.expires) return failed();
      forget();
      loading = null;
      if (current() && !doc.hidden) {
        if (press?.anchor.getClientRects().length && !press.anchor.closest('[hidden], [inert]')) {
          press.invoke(press);
        }
      } else if (press) explain('Checking your access. Try again shortly.');
      lit = messages = topics = tools = null;
    }
    if (ready) mount(ready);
    else void loadMenus().then(mount, async () => {
      if (loading !== attempt) return;
      // Keep the original deadline and cancellation while checking the build.
      // Only a confirmed change can replace Retry with a return to this view.
      const press = pending;
      const updated = press?.intended && await session.updated().catch(() => false);
      if (loading !== attempt) return;
      if (!updated || pending !== press || !current() || doc.hidden ||
          win.performance.now() >= press.expires) return failed();
      forget();
      retryNumber++;
      attempt.abort();
      loading = null;
      pieceFailed('Menu', signal, press.intended);
    });
  }
  function open(event, key) {
    if (signal.aborted || page.hidden || event.defaultPrevented) return;
    const { target, type, clientX, clientY } = event;
    const rail = target.closest(rails), card = target.closest('.message-card');
    if (!rail && !card || rail?.hasAttribute('data-conversation')) return;
    clearNotice();
    if (session.api.peopleChecking) {
      event.preventDefault();
      return explain('Checking your access. Try again shortly.');
    }
    if (doc.querySelector('dialog[open]')) {
      if (rail) {
        event.preventDefault();
        explain('A dialog is open. Close it or reload to use actions.');
      }
      return;
    }
    if (live) return live.invoke(event, key);
    const identity = () => card?.dataset.id ?? rail?.dataset.topicId ?? threadId(rail);
    const id = identity(), revision = messages?.get(id)?.revision;
    event.preventDefault();
    if (!id) return explain('Open the thread first to use its actions.');
    const intended = { id, rail: rail?.id, topic: rail?.dataset.topicId, thread: rail?.dataset.threadId };
    if (intended.topic) Object.assign(intended, actions.topicPlace(rail));
    if (key === 'reader' && card) intended.name = 'Reader';
    request(rail ?? card, ({ retried, expires }) => {
      if (!retried && type === 'keydown' && target !== doc.activeElement) return;
      if (!target.isConnected || !page.contains(target) || target.closest('[hidden], [inert]') ||
          identity() !== id || messages?.get(id)?.revision !== revision) {
        explain('The list changed. Open actions again.');
        return;
      }
      live.invoke({ target, type, clientX, clientY, expires, retried, preventDefault() {} }, key);
    }, { point: type === 'contextmenu' ? { x: clientX, y: clientY } : null,
      keyboard: type === 'keydown' ? target : null, retryable: !key, intended });
  }
  function pinMenu(anchor, label, pin, valid) {
    if (!current() || !anchor.isConnected || !valid()) return;
    if (live) return live.pinMenu(anchor, label, pin, valid);
    request(anchor, () => {
      if (anchor.isConnected && valid()) live.pinMenu(anchor, label, pin, valid);
    }, { intended: { id: pin.id } });
  }
  doc.addEventListener('click', event => {
    const anchor = event.target.closest('[data-attachment-menu]');
    if (!anchor || event.defaultPrevented || page.dataset.topic !== anchor.dataset.pinTopic) return;
    event.preventDefault();
    const { attachmentMenu: kind, pinMessage, pinAttachment } = anchor.dataset;
    pinMenu(anchor, kind === 'picture' ? 'Picture' : 'File',
      { kind, id: pinMessage, attachment_id: pinAttachment },
      () => anchor.dataset.pinMessage === pinMessage && anchor.dataset.pinAttachment === pinAttachment &&
        anchor.dataset.attachmentMenu === kind);
  }, { signal });
  function dismiss() {
    cancelHold();
    clearNotice();
    forget();
    lit = null;
    live?.dismiss();
  }
  function finish(id, key, source) {
    if (!id || !current()) return;
    const row = actions.threadRows.get(source);
    if (live) return live.finish(id, key, source, row);
    const prior = messages?.get(id);
    const focus = selected();
    request(source ?? doc.getElementById('messages'), () => {
      if (selected() === focus && (key === 'close-thread' || messages?.get(id) === prior)) live.finish(id, key, source, row);
    }, { intended: { id } });
  }
  const selected = () => doc.getElementById('messages').dataset.threadId;
  for (const id of ['close-thread', 'held-close-thread']) {
    doc.getElementById(id).addEventListener('click', () => finish(selected(), 'close-thread'), { signal });
  }
  // Escape, a different press or a new editing gesture supersedes the request.
  function supersede(event) {
    if (!pending && !note) return;
    if (event.key !== 'Escape' && (note?.contains(event.target) || event.key === 'Tab' && !pending)) return;
    const back = event.key === 'Escape' && note?.contains(event.target) && returnFocus;
    if (event.key === 'Escape') event.preventDefault();
    forget();
    if (back) back.focus({ preventScroll: true });
  }
  for (const type of ['pointerdown', 'keydown', 'input']) doc.addEventListener(type, supersede, { signal, capture: true });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'ArrowRight' || !event.metaKey || event.altKey || event.ctrlKey && event.shiftKey ||
        event.defaultPrevented || event.isComposing || event.keyCode === 229 || !current() || doc.querySelector('[role=menu]:not([hidden])') ||
        page.hasAttribute('data-new-thread') || doc.querySelector('dialog[open], [aria-modal=true]:not([hidden])') ||
        doc.documentElement.matches('.show-team, .show-knowledge, .show-pins, .show-threads') ||
        event.target.closest('input, textarea, select, [contenteditable], [role=textbox], #outline, #reply')) return;
    const source = event.target.closest('a[data-thread-id]');
    const id = source?.dataset.threadId || selected();
    if (!id) return;
    event.preventDefault();
    if (!event.repeat) finish(id, event.shiftKey ? 'mark-done' : event.ctrlKey ? 'aside' : 'close-thread', source);
  }, { signal, capture: true });
  const hover = win.matchMedia('(hover: hover) and (pointer: fine)');
  page.addEventListener('pointermove', event => {
    if (live) return;
    point = null;
    if (!hover.matches || event.pointerType === 'touch' || event.buttons) return;
    // A stationary pointer won't send the lazy passage listener a second move.
    const { target, clientX, clientY, pointerType, shiftKey } = event;
    const card = target.closest('.message-card');
    if (card && !pending && !note) point = { target, clientX, clientY, pointerType, shiftKey };
    const changed = lit !== card;
    lit = card;
    if (card && changed && !note) start();
  }, { signal });
  const cancelPoint = () => { point = null; };
  for (const type of ['pointerdown', 'pointercancel', 'focusin', 'keydown']) {
    doc.addEventListener(type, cancelPoint, { signal, capture: true });
  }
  win.addEventListener('blur', cancelPoint, { signal });
  page.addEventListener('pointerleave', () => { lit = point = null; }, { signal });
  page.addEventListener('focusin', event => {
    if (live) return;
    lit = event.target.matches('.message-card') ? event.target : null;
    if (lit && !note) start();
  }, { signal });
  // Ignore momentum events if the anchor is stationary. A delayed menu
  // must never appear at the old pointer position after scrolling away.
  doc.addEventListener('scroll', event => {
    if (point && event.target.contains(point.target)) cancelPoint();
    if (!pending || !event.target.contains(pending.anchor)) return;
    const { anchor, origin } = pending;
    const rect = anchor.getBoundingClientRect();
    if (rect.left !== origin.left || rect.top !== origin.top) forget();
  }, { signal, capture: true });
  win.addEventListener('resize', forget, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) dismiss(); }, { signal });
  signal.addEventListener('abort', () => { cancelHold(); clearNotice(); forget(); loading = lit = null; }, { once: true });
  page.addEventListener('click', event => {
    if (live || event.defaultPrevented || !current()) return;
    const chip = event.target.closest('.message-reactions button');
    if (!chip || chip.getAttribute('aria-disabled') === 'true') return;
    const card = chip.closest('.message-card'), id = card.dataset.id;
    const item = messages?.get(id), pressed = chip.getAttribute('aria-pressed'), emoji = chip.dataset.emoji;
    if (!item) return;
    event.preventDefault();
    request(card, () => {
      const next = messages?.get(id);
      if (next?.revision === item.revision && next.reactions?.version === item.reactions?.version &&
          chip.isConnected && page.contains(chip) && card.dataset.id === id && chip.dataset.emoji === emoji &&
          chip.getAttribute('aria-pressed') === pressed && !chip.closest('[hidden], [inert]')) chip.click();
    }, { intended: { id } });
  }, { signal });
  const narrow = win.matchMedia('(max-width: 760px)');
  let hold, held;
  function cancelHold() {
    if (hold) win.clearTimeout(hold.timer);
    hold = null;
  }
  page.addEventListener('pointerdown', event => {
    cancelHold();
    held = null;
    const row = event.target.closest(rails);
    if (!narrow.matches || !row || row.matches('button, .thread-title-button') || !event.isPrimary || event.button) return;
    const timer = win.setTimeout(() => {
      cancelHold();
      if (!row.isConnected || !narrow.matches) return;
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
    if (rail?.matches('[data-thread-choice]')) return open(event, rail.dataset.threadChoice);
    if (rail?.matches('#thread-more, #held-more, #window-actions')) return open(event);
    if (!rail || !event.detail) return;
    if (event.target.closest('.rail-actions')) return open(event);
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
    if (!picked && doc.getSelection()?.isCollapsed === false && !event.target.closest(rails) || event.target.closest('input, textarea, select, [contenteditable], .message-words a, .message-link, .md-code, .md-pre')) return;
    open(event);
    if (picked && event.defaultPrevented) doc.getSelection()?.removeAllRanges();
  }, { signal });
  page.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || !event.target.matches(rails) && doc.getSelection()?.isCollapsed === false) return;
    const node = event.target;
    if (!node.matches(rails + ', .message-actions, .message-card') || node !== doc.activeElement) return;
    if (!event.altKey && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return open(event);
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
    event.preventDefault();
    request(card, () => {
      if (doc.activeElement !== card || card.dataset.id !== id) return;
      live.light(card);
      card.querySelector('.message-bar button:enabled')?.focus();
    }, { intended: { id } });
  }, { signal });
  if (ready) start();
  return {
    start, dismiss,
    resume(piece, row) {
      const target = piece.rail || piece.thread ? [...doc.querySelectorAll(rails)].find(node =>
        piece.rail ? node.id === piece.rail : node.dataset.threadId === piece.thread) : row;
      if (!target) return;
      const show = () => {
        if (!current() || !target.isConnected) return;
        if (piece.name === 'Reactions') {
          live.light(target);
          target.querySelector('[data-action=react]:enabled')?.click();
        } else live.invoke({ target, type: 'keydown', preventDefault() {} });
      };
      if (live) show();
      else request(target, show, { intended: piece, retryable: true });
    },
    pinMenu,
    more(event, card) {
      if (live) return live.more(event, card);
      if (!current() || event.defaultPrevented) return;
      const { target, currentTarget, type, clientX, clientY } = event;
      const id = card.dataset.id, revision = messages?.get(id)?.revision;
      event.preventDefault();
      request(currentTarget, () => {
        if (currentTarget.isConnected && card.isConnected && card.dataset.id === id &&
            messages?.get(id)?.revision === revision) {
          live.more({ target, currentTarget, type, clientX, clientY, preventDefault() {} }, card);
        }
      }, { retryable: true, intended: { id } });
    },
    get open() { return !!pending || !!live?.open; },
    light(card, tapped) {
      if (live) return live.light(card);
      lit = card;
      if (tapped) {
        const id = card.dataset.id, revision = messages?.get(id)?.revision;
        request(card, () => {
          if (card.dataset.id === id && messages?.get(id)?.revision === revision) live.light(card);
        }, { retryable: true, intended: { id } });
      }
    },
    controls(card, item) {
      if (live) live.controls(card, item);
      else initial.chips(card, item);
    },
    topics(rows) {
      if (live) live.topics(rows);
      else topics = rows;
    },
    messages(rows, handlers) {
      if (live) live.messages(rows, handlers);
      else { messages = rows; tools = handlers; }
    },
  };
}
