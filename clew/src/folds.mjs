import { dayStart, watchDays } from '../../web/times.mjs';
import { layoutMoveMarkers, restoreByline } from './cards.mjs';
import { messageTime } from './threads.mjs';
import { foldLabel, historyGroup, watchTotal } from './fold-state.mjs';
import { mountSingleFolds } from './single-fold.mjs';

const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };

export function mountFolds(host, signal, room, topicId, place, menus, searchTarget) {
  const { api, bootstrap } = room;
  const doc = host.ownerDocument, win = doc.defaultView;
  const single = mountSingleFolds(host, signal, bootstrap, topicId, menus, room, searchTarget);
  const reply = doc.getElementById('reply'), states = new Map();
  const stayOpen = () => doc.documentElement.hasAttribute('data-expanded');
  let views, timer;
  const near = new win.IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
      near.unobserve(entry.target);
      const state = states.get(entry.target.dataset.root);
      if (state?.page.firstPaint) {
        state.page.firstPaint.then(() => {
          if (state.thread && !signal.aborted) void state.count.nearby();
        });
      } else void state?.count.nearby();
    }
  }, { rootMargin: '300px' });

  function create(root) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'stack-run';
    button.dataset.root = root;
    button.append(doc.createElement('strong'), doc.createElement('span'));
    const state = { button, expanded: stayOpen(), root };
    state.count = watchTotal({ api, bootstrap, signal, root, topicId, update(total) {
      state.total = total;
      if (state.thread) place.paint(() => draw(state));
    } });
    button.addEventListener('click', async () => {
      win.clearTimeout(timer);
      state.expanded = !state.expanded;
      draw(state, 'press');
      place.settled();
      if (!state.expanded || state.hidden.size || state.opening) return;
      // A newly opened gap has no visible history until the read
      // lands. A manual close or reopen still wins during that read.
      state.opening = true;
      try { await state.page.open(); }
      finally {
        state.opening = false;
        win.clearTimeout(timer);
      }
    });
    states.set(root, state);
    return state;
  }

  function range({ expanded, hidden, thread, total }) {
    if (expanded || !hidden.size) return '';
    const held = thread.messages.filter(item => hidden.has(item.id));
    const start = messageTime(held[0], thread.id), end = messageTime(held.at(-1), thread.id);
    // A sparse preview can name the opener without supplying the
    // other end of the interval. Never infer an omitted timestamp.
    if (held[0].id !== thread.id && total !== thread.messages.length) return '';
    if (dayStart(start) !== dayStart(Date.now())) return 'since ' + date.format(start);
    if (held.length < 2 || total !== thread.messages.length) return '';
    return time.format(start) + ' to ' + time.format(end);
  }
  signal.addEventListener('abort', watchDays({ doc, win, repaint() {
    for (const state of states.values()) if (state.thread) text(state.button.lastChild, range(state));
  } }), { once: true });

  // The same row always precedes the revealed cards. Neither a live
  // update nor a delayed count can replace the control under the pointer.
  function draw(state, reason = 'update', inView, pending) {
    const { button, thread, cards, total } = state;
    const pins = new Set([reply.dataset.replyTarget, doc.activeElement?.closest('.message-card')?.dataset.id, searchTarget]);
    if (state.afterOpener) pins.add(state.root);
    // An arrival, read receipt or released reply target must not take a
    // card away. Only an explicit close or an idle scroll can retire it.
    if (!state.expanded && reason !== 'press' && state.shown) {
      for (const id of state.shown) if (!inView || inView.has(id)) pins.add(id);
    }
    const { count, hidden, afterNew } = historyGroup(thread.messages, views.reader, total, pins, state.page);
    // When only the middle of the thread is missing, put the pending
    // count in the gap's own slot. A short history then swaps labels
    // without moving the opener, its next byline or the writer.
    if (!state.shown && count == null && !hidden.size && state.page.gaps.size === 1 &&
        state.page.buttons.has(state.root) && !afterNew.has(state.root)) state.afterOpener = true;
    state.shown = new Set();
    state.hidden = hidden;
    if (count === 0) {
      near.unobserve(button);
      button.remove();
      state.expanded = stayOpen();
      state.afterOpener = false;
    } else {
      const first = cards.values().next().value;
      button.classList.toggle('after-opener', !!state.afterOpener);
      if (state.afterOpener) {
        if (first.nextElementSibling !== button) first.after(button);
      } else if (first.previousElementSibling !== button) first.before(button);
      // If the only older messages are on another page, Load more is
      // the one action available. There is no loaded history to close.
      button.hidden = stayOpen() && state.expanded && !hidden.size && state.page.gaps.size > 0;
      button.setAttribute('aria-expanded', String(state.expanded));
      text(button.firstChild, foldLabel(count, state.expanded));
      text(button.lastChild, range(state));
      if (count == null) near.observe(button);
    }
    for (const [id, gap] of state.page.buttons) {
      gap.hidden = !state.page.arriving?.has(id) &&
        (total === cards.size || (count !== 0 && !state.expanded && !afterNew.has(id)));
    }
    const markerBefore = layoutMoveMarkers(host, state.page.breaks, state.expanded ? null : hidden);
    let afterHidden = false, previous;
    for (const [id, card] of cards) {
      const hide = !state.expanded && hidden.has(id);
      if (card.hidden !== hide) card.hidden = hide;
      if (!hide) {
        state.shown.add(id);
        let before = card.previousElementSibling;
        if (markerBefore) while (before?.matches('.message-moved')) before = before.previousElementSibling;
        const afterGap = before?.matches('.history-gap:not([hidden])') ||
          (state.afterOpener && !state.expanded && previous?.id === state.root);
        restoreByline(card, afterHidden || afterGap, previous, markerBefore?.get(id));
        previous = views.messages.get(id);
      }
      afterHidden = hide;
    }
    single.update(views.messages, reply.dataset.replyTarget, cards.values(), inView, pending);
  }

  doc.documentElement.addEventListener('readingchoice', event => {
    if (event.detail !== 'expanded') return;
    win.clearTimeout(timer);
    // Keep the current line when folding again. Reuse loaded history and
    // its paging controls without starting a read for every visible gap.
    const pin = place.visible();
    const visible = new Set([pin?.id]);
    place.paint(() => {
      for (const state of states.values()) if (state.thread) {
        state.expanded = stayOpen();
        draw(state, 'update', visible);
      }
    }, false, null, pin);
  }, { signal });

  // Refold only on reaching the cover or the end from inside history.
  // Restoring a place, or opening the row in a short viewport, is not a scroll.
  win.addEventListener('scroll', () => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      if (single.busy()) return;
      for (const state of states.values()) {
        if (!state.thread || state.opening) continue;
        const { cards, hidden, button } = state;
        const inView = new Set();
        for (const id of state.shown) {
          const box = cards.get(id).getBoundingClientRect();
          if (box.bottom > 0 && box.top < win.innerHeight) inView.add(id);
        }
        const last = cards.get(state.thread.messages.at(-1).id);
        const atEnd = last.getBoundingClientRect().bottom <= win.innerHeight;
        const close = !stayOpen() && state.expanded && (atEnd || button.getBoundingClientRect().top >= 0) &&
          ![...hidden].some(id => inView.has(id));
        if (!close) {
          // Off-screen paragraphs can shorten even inside open history.
          if (inView.size !== state.shown.size) place.paint(() => draw(state, 'idle', inView));
          continue;
        }
        const pin = atEnd ? { id: last.dataset.id,
          top: last.querySelector('.message-words').getBoundingClientRect().top } : null;
        state.expanded = false;
        place.paint(() => draw(state, 'idle', inView), false, null, pin);
      }
    }, 250);
  }, { signal, passive: true });
  const observer = new win.MutationObserver(() => {
    for (const state of states.values()) if (state.thread) draw(state);
  });
  observer.observe(reply, { attributes: true, attributeFilter: ['data-reply-target'] });
  signal.addEventListener('abort', () => {
    win.clearTimeout(timer);
    near.disconnect();
    observer.disconnect();
    states.clear();
  }, { once: true });

  function render(current, opening, target, page) {
    views = current;
    const groups = new Map();
    for (const card of host.querySelectorAll('.message-card')) {
      const item = views.messages.get(card.dataset.id);
      const root = item.stack_position?.root_id || item.id;
      if (!groups.has(root)) groups.set(root, new Map());
      groups.get(root).set(item.id, card);
    }
    for (const state of states.values()) if (!groups.has(state.root)) {
      near.unobserve(state.button);
      state.button.remove();
      state.thread = state.cards = state.shown = null;
    }
    if (!groups.size) single.update(views.messages, reply.dataset.replyTarget, []);
    // Measure all newly drawn threads in the same layout pass.
    const pending = [];
    const { rows, commit } = opening;
    for (const [id, cards] of groups) {
      const state = states.get(id) ?? create(id);
      const messages = [...cards.keys()].map(key => views.messages.get(key));
      state.thread = { id, messages, membership: views.membershipRevision,
        newest: Math.max(...messages.map(item => item.seq)) };
      state.cards = cards;
      state.page = page;
      state.total = state.count.observe(state.thread, rows.get(id), commit, page);
      if (target && cards.has(target) && historyGroup(messages, views.reader, state.total, undefined, page).hidden.has(target)) {
        state.expanded = true;
      }
      draw(state, 'update', undefined, pending);
    }
    single.finish(pending);
  }
  render.reveal = id => {
    const state = states.get(host.dataset.threadId);
    if (!state?.cards?.get(id)?.hidden) return;
    state.expanded = true;
    draw(state, 'press');
  };
  return render;
}
